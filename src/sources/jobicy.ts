import type { ScrapedJob, SearchSettings } from '../config/types.js';
import { extractJobMetadataFromText } from '../services/compensation.js';
import { stripHtml } from '../services/text-utils.js';
import { fetchText, politeDelay } from './http.js';

export interface JobicyRawJob {
  id?: string | number;
  url?: string;
  jobTitle?: string;
  companyName?: string;
  jobIndustry?: string[];
  jobType?: string[];
  jobTypeSlugs?: string[];
  jobLevel?: string;
  jobGeo?: string;
  jobExcerpt?: string;
  jobDescription?: string;
  pubDate?: string;
  expiryDate?: string;
  annualSalaryMin?: number | string;
  annualSalaryMax?: number | string;
  salaryCurrency?: string;
}

interface JobicyResponse {
  jobs?: JobicyRawJob[];
}

const MAX_JOBICY_JOB_AGE_DAYS = 90;
const JOBICY_INTERN_REGEX = /\b(?:intern|internship|est[aá]gio|estagi[aá]ri[oa])\b/i;

export function mapJobicyJob(
  raw: JobicyRawJob,
  options?: { internshipsOnly?: boolean; nowMs?: number },
): ScrapedJob | null {
  const title = stripHtml(raw.jobTitle ?? '').trim();
  const url = (raw.url ?? '').trim();
  if (!title || !url || raw.id === undefined || raw.id === null) return null;

  const nowMs = options?.nowMs ?? Date.now();
  if (raw.expiryDate) {
    const expMs = Date.parse(raw.expiryDate);
    if (Number.isFinite(expMs) && expMs < nowMs - 24 * 60 * 60 * 1000) {
      return null;
    }
  }
  if (raw.pubDate) {
    const pubMs = Date.parse(raw.pubDate);
    if (Number.isFinite(pubMs) && nowMs - pubMs > MAX_JOBICY_JOB_AGE_DAYS * 24 * 60 * 60 * 1000) {
      return null;
    }
  }

  const jobTypeText = Array.isArray(raw.jobType) ? raw.jobType.join(' ') : '';
  const internSignal = `${title} ${jobTypeText} ${raw.jobLevel ?? ''}`;
  if (options?.internshipsOnly !== false && !JOBICY_INTERN_REGEX.test(internSignal)) {
    return null;
  }

  const geo = (raw.jobGeo ?? '').trim();
  const isBrazil = /\b(?:brazil|brasil)\b/i.test(geo);
  const locationLabel = geo
    ? isBrazil
      ? 'Remoto (Brasil)'
      : `Remoto (${geo})`
    : 'Remoto';

  const rawDesc = raw.jobDescription || raw.jobExcerpt || '';
  const description = rawDesc ? stripHtml(rawDesc).slice(0, 2000) : undefined;
  const meta = description ? extractJobMetadataFromText(description) : {};

  let stipend = meta.stipend;
  if (!stipend && (raw.annualSalaryMin || raw.annualSalaryMax)) {
    const cur = (raw.salaryCurrency ?? '').trim() || 'USD';
    const min = Number(raw.annualSalaryMin);
    const max = Number(raw.annualSalaryMax);
    if (Number.isFinite(min) && min > 0 && Number.isFinite(max) && max > min) {
      stipend = `${cur} ${min.toLocaleString('pt-BR')} a ${max.toLocaleString('pt-BR')}/ano`;
    } else if (Number.isFinite(max) && max > 0) {
      stipend = `${cur} ${max.toLocaleString('pt-BR')}/ano`;
    } else if (Number.isFinite(min) && min > 0) {
      stipend = `${cur} ${min.toLocaleString('pt-BR')}/ano`;
    }
  }

  return {
    source: 'jobicy',
    sourceLabel: 'Jobicy',
    externalId: String(raw.id),
    title,
    company: (raw.companyName ?? '').trim(),
    city: '',
    state: '',
    locationLabel,
    modality: 'remoto',
    stipend,
    benefits: meta.benefits,
    schedule: meta.schedule,
    description,
    url,
    publishedAt: raw.pubDate,
    deadlineAt: raw.expiryDate,
  };
}

export async function scanJobicy(search: SearchSettings): Promise<ScrapedJob[]> {
  const cfg = search.sources.jobicy;
  if (!cfg?.enabled) return [];

  const maxCount = Math.max(10, Math.min(cfg.maxCount || 50, 100));
  const internshipsOnly = cfg.internshipsOnly !== false;
  const geos = (cfg.geo ?? 'brazil')
    .split(/[,;]+/)
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  const targets = geos.length > 0 ? geos : ['brazil'];

  const deduped = new Map<string, ScrapedJob>();

  for (let i = 0; i < targets.length; i += 1) {
    const geo = targets[i];
    const params = new URLSearchParams({
      count: String(maxCount),
      geo,
    });
    const url = `https://jobicy.com/api/v2/remote-jobs?${params.toString()}`;
    const res = await fetchText(url, {
      headers: { Accept: 'application/json' },
      timeoutMs: 15_000,
    });
    if (!res.ok) {
      throw new Error(`Jobicy HTTP ${res.status} (${geo})`);
    }
    const payload = JSON.parse(res.text) as JobicyResponse;
    const list = Array.isArray(payload.jobs) ? payload.jobs : [];
    for (const raw of list) {
      const mapped = mapJobicyJob(raw, { internshipsOnly });
      if (mapped) deduped.set(mapped.externalId, mapped);
    }
    if (i < targets.length - 1) {
      await politeDelay(300, 600);
    }
  }

  return [...deduped.values()];
}
