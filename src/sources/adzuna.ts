import type { ScrapedJob, SearchSettings, WorkModality } from '../config/types.js';
import { extractJobMetadataFromText } from '../services/compensation.js';
import { formatBrlCurrency, stripHtml } from '../services/text-utils.js';
import { fetchText, politeDelay } from './http.js';

export interface AdzunaRawJob {
  id?: string | number;
  title?: string;
  description?: string;
  redirect_url?: string;
  created?: string;
  salary_min?: number;
  salary_max?: number;
  contract_type?: string;
  company?: { display_name?: string };
  location?: { display_name?: string; area?: string[] };
  category?: { label?: string; tag?: string };
}

interface AdzunaSearchResponse {
  results?: AdzunaRawJob[];
  count?: number;
}

const MAX_ADZUNA_JOB_AGE_DAYS = 90;

function detectAdzunaModality(text: string): WorkModality {
  if (/\b(?:100%\s*remoto|remoto|home office|trabalho remoto|teletrabalho)\b/i.test(text)) {
    return 'remoto';
  }
  if (/\bh[ií]brid[oa]\b/i.test(text)) {
    return 'hibrido';
  }
  return 'nao_informado';
}

function parseAdzunaLocation(raw: AdzunaRawJob, country: string): {
  city: string;
  state: string;
  locationLabel: string;
} {
  const area = Array.isArray(raw.location?.area) ? raw.location.area.filter(Boolean) : [];
  const display = (raw.location?.display_name ?? '').trim();

  if (country.toLowerCase() === 'br') {
    // Typical Adzuna BR area: ["Brasil", "Bahia", "Salvador"]
    const state = area.length >= 2 ? area[1].trim() : '';
    const city = area.length >= 3 ? area[2].trim() : area.length === 2 ? '' : '';
    const locationLabel =
      [city, state].filter(Boolean).join(' - ') || display || 'Brasil';
    return { city, state, locationLabel };
  }

  return {
    city: area[area.length - 1] ?? '',
    state: '',
    locationLabel: display || country.toUpperCase(),
  };
}

export function mapAdzunaJob(
  raw: AdzunaRawJob,
  country = 'br',
  nowMs = Date.now(),
): ScrapedJob | null {
  const title = stripHtml(raw.title ?? '').trim();
  const url = (raw.redirect_url ?? '').trim();
  if (!title || !url || raw.id === undefined || raw.id === null) return null;

  if (raw.created) {
    const pubMs = Date.parse(raw.created);
    if (Number.isFinite(pubMs) && nowMs - pubMs > MAX_ADZUNA_JOB_AGE_DAYS * 24 * 60 * 60 * 1000) {
      return null;
    }
  }

  const description = raw.description ? stripHtml(raw.description) : undefined;
  const loc = parseAdzunaLocation(raw, country);
  const modality = detectAdzunaModality(`${title}\n${loc.locationLabel}\n${description ?? ''}`);
  const locationLabel =
    modality === 'remoto'
      ? loc.city
        ? `Remoto (${loc.city}${loc.state ? ` - ${loc.state}` : ''})`
        : 'Remoto'
      : loc.locationLabel;

  let stipend: string | undefined;
  const minSal = typeof raw.salary_min === 'number' && raw.salary_min >= 200 ? raw.salary_min : undefined;
  const maxSal = typeof raw.salary_max === 'number' && raw.salary_max >= 200 ? raw.salary_max : undefined;
  if (country.toLowerCase() === 'br') {
    if (minSal && maxSal && Math.round(minSal) !== Math.round(maxSal)) {
      stipend = `${formatBrlCurrency(minSal)} a ${formatBrlCurrency(maxSal)}`;
    } else if (maxSal ?? minSal) {
      stipend = formatBrlCurrency(maxSal ?? minSal);
    }
  }

  const meta = description ? extractJobMetadataFromText(description) : {};

  return {
    source: 'adzuna',
    sourceLabel: 'Adzuna',
    externalId: String(raw.id),
    title,
    company: (raw.company?.display_name ?? '').trim(),
    city: loc.city,
    state: loc.state,
    locationLabel,
    modality,
    stipend: stipend ?? meta.stipend,
    benefits: meta.benefits,
    schedule: meta.schedule,
    description,
    url,
    publishedAt: raw.created,
  };
}

export async function scanAdzuna(search: SearchSettings): Promise<ScrapedJob[]> {
  const cfg = search.sources.adzuna;
  if (!cfg?.enabled) return [];

  const appId = (cfg.appId ?? '').trim() || (process.env.ADZUNA_APP_ID ?? '').trim();
  const appKey = (cfg.appKey ?? '').trim() || (process.env.ADZUNA_APP_KEY ?? '').trim();
  if (!appId || !appKey) {
    throw new Error(
      'Adzuna ativado sem credenciais: informe ADZUNA_APP_ID e ADZUNA_APP_KEY no Painel Web (aba Fontes) ou no .env.',
    );
  }

  const country = (cfg.country ?? 'br').trim().toLowerCase() || 'br';
  const where = (cfg.where ?? 'Salvador').trim() || 'Salvador';
  const maxPages = Math.max(1, Math.min(cfg.maxPages || 2, 5));

  const deduped = new Map<string, ScrapedJob>();

  const runQuery = async (what: string, location: string | undefined, pages: number) => {
    for (let page = 1; page <= pages; page += 1) {
      const params = new URLSearchParams({
        app_id: appId,
        app_key: appKey,
        results_per_page: '25',
        what,
        'content-type': 'application/json',
      });
      if (location) params.set('where', location);

      const url = `https://api.adzuna.com/v1/api/jobs/${encodeURIComponent(country)}/search/${page}?${params.toString()}`;
      const res = await fetchText(url, { timeoutMs: 15_000 });
      if (!res.ok) {
        throw new Error(`Adzuna HTTP ${res.status}`);
      }
      const payload = JSON.parse(res.text) as AdzunaSearchResponse;
      const results = Array.isArray(payload.results) ? payload.results : [];
      for (const raw of results) {
        const mapped = mapAdzunaJob(raw, country);
        if (mapped) deduped.set(mapped.externalId, mapped);
      }
      if (results.length < 25) break;
      await politeDelay(350, 700);
    }
  };

  await runQuery('estagio', where, maxPages);

  if (search.includeRemote) {
    await politeDelay(400, 800);
    await runQuery('estagio remoto', undefined, 1);
  }

  return [...deduped.values()];
}
