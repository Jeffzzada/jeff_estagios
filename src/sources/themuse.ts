import type { ScrapedJob, SearchSettings, WorkModality } from '../config/types.js';
import { extractJobMetadataFromText } from '../services/compensation.js';
import { stripHtml } from '../services/text-utils.js';
import { fetchText, politeDelay } from './http.js';

export interface TheMuseRawJob {
  id?: string | number;
  name?: string;
  contents?: string;
  publication_date?: string;
  company?: { name?: string };
  locations?: Array<{ name?: string }>;
  levels?: Array<{ name?: string; short_name?: string }>;
  categories?: Array<{ name?: string }>;
  refs?: { landing_page?: string };
}

interface TheMuseResponse {
  results?: TheMuseRawJob[];
  page_count?: number;
}

const MAX_THE_MUSE_JOB_AGE_DAYS = 90;

export function mapTheMuseJob(
  raw: TheMuseRawJob,
  options?: { includeRemoteOnly?: boolean; nowMs?: number },
): ScrapedJob | null {
  const title = (raw.name ?? '').trim();
  const url = (raw.refs?.landing_page ?? '').trim();
  if (!title || !url || raw.id === undefined || raw.id === null) return null;

  const nowMs = options?.nowMs ?? Date.now();
  if (raw.publication_date) {
    const pubMs = Date.parse(raw.publication_date);
    if (
      Number.isFinite(pubMs) &&
      nowMs - pubMs > MAX_THE_MUSE_JOB_AGE_DAYS * 24 * 60 * 60 * 1000
    ) {
      return null;
    }
  }

  const locationNames = (raw.locations ?? [])
    .map((l) => (l.name ?? '').trim())
    .filter(Boolean);
  const locJoined = locationNames.join(', ');
  const isRemote = /remote|flexible/i.test(locJoined);
  const isBrazil = /\b(?:brazil|brasil|salvador|bahia)\b/i.test(locJoined);

  if (options?.includeRemoteOnly !== false && !isRemote && !isBrazil) {
    return null;
  }

  const isSalvador = /\bsalvador\b/i.test(locJoined);
  const modality: WorkModality = isRemote ? 'remoto' : 'presencial';
  const city = isSalvador ? 'Salvador' : isBrazil ? locJoined.split(',')[0].trim() : '';
  const state = isSalvador ? 'BA' : isBrazil ? 'Brasil' : '';
  const locationLabel = isRemote
    ? isBrazil
      ? `Remoto (${city || 'Brasil'})`
      : 'Remoto'
    : locJoined || 'Internacional';

  const description = raw.contents ? stripHtml(raw.contents).slice(0, 2000) : undefined;
  const meta = description ? extractJobMetadataFromText(description) : {};

  return {
    source: 'themuse',
    sourceLabel: 'The Muse',
    externalId: String(raw.id),
    title,
    company: (raw.company?.name ?? '').trim(),
    city,
    state,
    locationLabel,
    modality,
    stipend: meta.stipend,
    benefits: meta.benefits,
    schedule: meta.schedule,
    description,
    url,
    publishedAt: raw.publication_date,
  };
}

export async function scanTheMuse(search: SearchSettings): Promise<ScrapedJob[]> {
  const cfg = search.sources.themuse;
  if (!cfg?.enabled) return [];

  const apiKey = (cfg.apiKey ?? '').trim() || (process.env.THE_MUSE_API_KEY ?? '').trim();
  const maxPages = Math.max(1, Math.min(cfg.maxPages || 2, 5));
  const includeRemoteOnly = cfg.includeRemoteOnly !== false;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  if (apiKey) {
    headers['X-Muse-Api-Key'] = apiKey;
  }

  const deduped = new Map<string, ScrapedJob>();

  for (let page = 1; page <= maxPages; page += 1) {
    const params = new URLSearchParams({
      level: 'Internship',
      page: String(page),
    });
    if (includeRemoteOnly) {
      params.set('location', 'Flexible / Remote');
    }

    const url = `https://www.themuse.com/api/public/v2/jobs?${params.toString()}`;
    const res = await fetchText(url, { headers, timeoutMs: 15_000 });
    if (!res.ok) {
      throw new Error(
        res.status === 401 || res.status === 403
          ? `The Muse HTTP ${res.status} (verifique THE_MUSE_API_KEY na aba Fontes).`
          : `The Muse HTTP ${res.status}`,
      );
    }

    const payload = JSON.parse(res.text) as TheMuseResponse;
    const results = Array.isArray(payload.results) ? payload.results : [];
    for (const raw of results) {
      const mapped = mapTheMuseJob(raw, { includeRemoteOnly });
      if (mapped) deduped.set(mapped.externalId, mapped);
    }

    const pageCount = Number(payload.page_count ?? 0);
    if (results.length === 0 || (pageCount > 0 && page >= pageCount)) {
      break;
    }
    await politeDelay(350, 700);
  }

  return [...deduped.values()];
}
