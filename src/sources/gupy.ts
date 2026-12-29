import type { ScrapedJob, SearchSettings, WorkModality } from '../config/types.js';
import { extractJobMetadataFromText } from '../services/compensation.js';
import { stripHtml } from '../services/text-utils.js';
import { fetchText, politeDelay } from './http.js';

interface GupyRawJob {
  id: number | string;
  name?: string;
  description?: string;
  careerPageName?: string;
  type?: string;
  publishedDate?: string;
  applicationDeadline?: string;
  workplaceType?: string;
  city?: string;
  state?: string;
  jobUrl?: string;
}

interface GupyNextData {
  props?: {
    pageProps?: {
      initialJobList?: {
        data?: GupyRawJob[];
        pagination?: {
          total?: number;
          limit?: number;
          offset?: number;
        };
      };
    };
  };
}

function mapGupyModality(workplaceType?: string): WorkModality {
  const norm = (workplaceType ?? '').toLowerCase();
  if (norm === 'remote') return 'remoto';
  if (norm === 'hybrid') return 'hibrido';
  if (norm === 'on-site' || norm === 'onsite') return 'presencial';
  return 'nao_informado';
}

export function parseGupyNextData(html: string): {
  jobs: GupyRawJob[];
  total: number;
  limit: number;
} {
  const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('Gupy não retornou __NEXT_DATA__ (possível bloqueio ou mudança de página).');
  }
  const parsed = JSON.parse(match[1]) as GupyNextData;
  const list = parsed.props?.pageProps?.initialJobList;
  const jobs = Array.isArray(list?.data) ? list.data : [];
  const total = Number(list?.pagination?.total ?? jobs.length);
  const limit = Number(list?.pagination?.limit ?? 12) || 12;
  return { jobs, total, limit };
}

const GENERIC_CAREER_PAGE_REGEX =
  /^(?:oportunidades?|carreiras?|vagas?|trabalhe\s+conosco|portal\s+(?:de\s+)?(?:carreiras?|vagas?)|recrutamento(?:\s+e\s+sele[cç][aã]o)?|banco\s+de\s+talentos|talent\s+pool|gupy|vem\s+ser.*|fa[cç]a\s+parte.*)$/i;

const IGNORED_GUPY_SUBDOMAINS = new Set(['portal', 'www', 'login', 'employability-portal']);

function formatSubdomainAsCompany(jobUrl: string): string {
  try {
    const host = new URL(jobUrl).hostname.toLowerCase();
    const match = host.match(/^([a-z0-9-]+)\.gupy\.io$/i);
    if (!match) return '';
    const sub = match[1];
    if (IGNORED_GUPY_SUBDOMAINS.has(sub)) return '';

    const cleaned = sub
      .replace(/^(?:carreiras|vagas|talentos|rh)-/i, '')
      .replace(/-(?:carreiras|vagas|talentos|rh)$/i, '')
      .replace(/[-_]+/g, ' ')
      .trim();

    if (!cleaned) return '';
    return cleaned.replace(/\b[a-zà-ÿ]/gi, (ch) => ch.toUpperCase());
  } catch {
    return '';
  }
}

export function resolveGupyCompanyName(
  careerPageName: string | undefined,
  jobUrl: string,
): string {
  const rawName = (careerPageName ?? '').replace(/\s+/g, ' ').trim();
  if (rawName && !GENERIC_CAREER_PAGE_REGEX.test(rawName)) {
    return rawName;
  }
  const fromUrl = formatSubdomainAsCompany(jobUrl);
  return fromUrl || rawName;
}

export interface GupyDetailPageData {
  externalId?: string;
  status?: string;
  title?: string;
  company?: string;
  city?: string;
  state?: string;
  locationLabel?: string;
  modality?: WorkModality;
  stipend?: string;
  benefits?: string;
  schedule?: string;
  description?: string;
  summary?: string;
  requirements?: string;
  url?: string;
}

const GUPY_CANONICAL_HEADINGS = [
  'Responsabilidades e atribui[cç][oõ]es',
  'Requisitos e qualifica[cç][oõ]es',
  'Informa[cç][oõ]es adicionais',
  'Etapas do processo(?: seletivo)?',
  'Atividades da vaga:?',
];

const GUPY_OPTIONAL_HEADINGS = [
  'Sobre a oportunidade',
  'Sobre a vaga',
  'Sobre a empresa',
  'Quem somos',
  'Principais atividades',
  'Principais responsabilidades',
  'O que voc[eê] vai fazer',
  'O que esperamos de voc[eê]',
  'O que buscamos',
  'O que oferecemos',
  'Seu dia a dia',
  'Seus desafios',
  'Miss[aã]o da vaga',
  'Objetivo da vaga',
  'Ser[aá] um diferencial(?: se voc[eê] possuir)?:?',
];

const GUPY_SECTION_HEADINGS = [...GUPY_CANONICAL_HEADINGS, ...GUPY_OPTIONAL_HEADINGS];

const GUPY_DUTIES_HEADING_REGEX =
  /^(?:responsabilidades e atribui[cç][oõ]es|principais atividades|principais responsabilidades|o que voc[eê] vai fazer|atividades da vaga|sobre a vaga|sobre a oportunidade|seu dia a dia|seus desafios|miss[aã]o da vaga|objetivo da vaga|atividades|atribui[cç][oõ]es)\s*:?$/i;

const GUPY_REQ_HEADING_REGEX = /^(?:requisitos e qualifica[cç][oõ]es|requisitos|pr[eé]-requisitos)\s*:?$/i;

const GUPY_COMPANY_INTRO_REGEX =
  /^(?:somos\b|fa[cç]a parte\b|venha fazer parte\b|vem ser\b|h[aá]\s+mais\s+de\b|fundad[ao]\s+em\b|criad[ao]\s+em\b|nosso\s+modelo\s+de\s+gest[aã]o\b|valorizamos\b|neg[oó]cio\s*:|miss[aã]o\s*:|vis[aã]o\s*:|valores\s*:|saiba\s+mais\s*:|conhe[cç]a\b|estamos\s+em\s+busca\s+de\s+estudantes\s+para\s+nosso\s+banco\s+de\s+talentos\b|as\s+oportunidades\s+surgem\s+ao\s+longo\s+do\s+ano\b|buscamos\s+pessoas\s+com\s+interesse\s+genu[ií]no\b|a\s+[\p{Lu}][\p{L}\p{N}'’&\s-]{1,45}\s+[eé]\s+(?:uma?|o|a)\b|o\s+[\p{Lu}][\p{L}\p{N}'’&\s-]{1,45}\s+(?:[eé]\s+(?:um|uma|o|a)|busca\s+para\s+seu\s+quadro|re[uú]ne)\b|aqui,\s+voc[eê]\b|com\s+\d+\s+anos\b|integra\s+uma\s+rede\b|como\s+centro\s+contempor[aâ]neo\b)/iu;

const GUPY_CANONICAL_BOUNDARY_RE = new RegExp(
  `(${GUPY_CANONICAL_HEADINGS.join('|')})`,
  'gi',
);

// Optional headings only split at line start or when glued directly to previous text (no space),
// preventing mid-sentence matches like "Como será seu dia a dia:".
const GUPY_OPTIONAL_BOUNDARY_RE = new RegExp(
  `(?:^|\\n|(?<=\\S))(${GUPY_OPTIONAL_HEADINGS.join('|')})`,
  'gi',
);

export function normalizeGupyText(raw: string): string {
  if (!raw) return '';
  let text = stripHtml(raw);

  // Separate glued section headings (common in Gupy __NEXT_DATA__ initialJobList descriptions)
  text = text
    .replace(GUPY_CANONICAL_BOUNDARY_RE, '\n\n$1\n')
    .replace(GUPY_OPTIONAL_BOUNDARY_RE, '\n\n$1\n');

  // Separate common glued inline sub-labels (e.g. "qualificaçõesCurso elegível:", "adicionaisBolsa estágio:")
  text = text.replace(
    /(?<!\n)(Curso eleg[ií]vel:|Bolsa(?:\s+(?:est[aá]gio|aux[ií]lio))?:|Benef[ií]cios:|Hor[aá]rio:|Pr[eé]-requisitos:|Diferenciais:|Atividades da [Vv]aga:)/g,
    '\n$1 ',
  );

  // Fix missing spaces after punctuation glued to a new sentence or bullet (preserving URLs & "S.A.")
  text = text
    .replace(/([a-zà-ÿ0-9)])([;!?])([A-ZÀ-Ý✔️•])/g, '$1$2 $3')
    .replace(/([a-zà-ÿ0-9)])\.([A-ZÀ-Ý][a-zà-ÿ])/g, '$1. $2')
    .replace(/(✔️|🔗|•)(?=\S)/g, '\n$1 ');

  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function cleanGupySummaryBody(body: string): string {
  return body
    .replace(
      /^(?:[\p{Emoji_Presentation}\p{Extended_Pictographic}\uFE0F\s]+)?(?:como\s+ser[aá]\s+(?:o\s+)?seu\s+dia\s+a\s+dia|atividades(?:\s+da\s+vaga)?|atribui[cç][oõ]es|responsabilidades|requisitos|pr[eé]-requisitos)\s*:\s*/iu,
      '',
    )
    .replace(/^[:\-–•]\s*/, '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-•–*✔️\s]+/, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/;\s*/g, '; ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripLeadingCompanyIntro(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[🔗•\-*\s]+/, '').trim())
    .filter(Boolean);

  let idx = 0;
  while (idx < sentences.length && GUPY_COMPANY_INTRO_REGEX.test(sentences[idx])) {
    idx += 1;
  }

  const remaining = sentences.slice(idx).join(' ').trim();
  return remaining.length >= 25 ? remaining : text.trim();
}

/**
 * Extracts a concise, job-focused summary from Gupy descriptions by skipping
 * leading institutional / "about the company" blurbs and jumping straight to
 * responsibilities/duties (or requirements when no duties heading exists).
 */
export function extractGupySummary(rawOrNormalized: string): string | undefined {
  const normalized = normalizeGupyText(rawOrNormalized);
  if (!normalized) return undefined;

  const lines = normalized.split(/\r?\n/).map((l) => l.trim());
  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current: { heading: string; lines: string[] } = { heading: '', lines: [] };

  const isSectionHeading = (line: string): boolean => {
    if (!line || line.length > 65) return false;
    return GUPY_SECTION_HEADINGS.some((pattern) =>
      new RegExp(`^${pattern}\\s*:?$`, 'i').test(line),
    );
  };

  for (const line of lines) {
    if (!line) continue;
    if (isSectionHeading(line)) {
      if (current.heading || current.lines.length > 0) {
        sections.push(current);
      }
      current = { heading: line.replace(/:$/, '').trim(), lines: [] };
      continue;
    }
    current.lines.push(line);
  }
  if (current.heading || current.lines.length > 0) {
    sections.push(current);
  }

  // 1. Prefer job duties / responsibilities section
  const dutiesSection = sections.find(
    (s) => s.heading && GUPY_DUTIES_HEADING_REGEX.test(s.heading) && s.lines.length > 0,
  );
  if (dutiesSection) {
    const cleaned = cleanGupySummaryBody(dutiesSection.lines.join('\n'));
    if (cleaned) return cleaned;
  }

  // 2. Fallback: requirements section (e.g. talent programs without explicit duties)
  const reqSection = sections.find(
    (s) => s.heading && GUPY_REQ_HEADING_REGEX.test(s.heading) && s.lines.length > 0,
  );
  if (reqSection) {
    const cleaned = cleanGupySummaryBody(reqSection.lines.join('\n'));
    if (cleaned) return cleaned;
  }

  // 3. Fallback: strip introductory company blurb from unstructured description
  const introStripped = stripLeadingCompanyIntro(normalized);
  return cleanGupySummaryBody(introStripped) || undefined;
}

export function parseGupyDetailHtml(html: string, pageUrl: string): GupyDetailPageData {
  const match = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    return { url: pageUrl };
  }

  try {
    const parsed = JSON.parse(match[1]) as {
      props?: {
        pageProps?: {
          canonicalUrl?: string;
          job?: {
            id?: number | string;
            status?: string;
            name?: string;
            description?: string;
            responsibilities?: string;
            prerequisites?: string;
            relevantExperiences?: string;
            additionalInformation?: string;
            addressCity?: string;
            addressState?: string;
            addressStateShortName?: string;
            workplaceType?: string;
            careerPage?: { name?: string };
            company?: { name?: string };
          };
        };
      };
    };

    const pp = parsed.props?.pageProps;
    const job = pp?.job;
    if (!job) return { url: pp?.canonicalUrl || pageUrl };

    const url = pp?.canonicalUrl || pageUrl;
    const city = (job.addressCity ?? '').trim();
    const state = (job.addressStateShortName || job.addressState || '').trim();
    const modality = mapGupyModality(job.workplaceType);
    const locationLabel =
      modality === 'remoto'
        ? city
          ? `Remoto (${city}${state ? ` - ${state}` : ''})`
          : 'Remoto'
        : [city, state].filter(Boolean).join(' - ') || undefined;

    const cleanResponsibilities = job.responsibilities ? normalizeGupyText(job.responsibilities) : '';
    const cleanPrerequisites = job.prerequisites ? normalizeGupyText(job.prerequisites) : '';
    const cleanAdditional = job.additionalInformation ? normalizeGupyText(job.additionalInformation) : '';
    const cleanExperiences = job.relevantExperiences ? normalizeGupyText(job.relevantExperiences) : '';
    const cleanIntroDesc = job.description ? normalizeGupyText(job.description) : '';

    const summary =
      (cleanResponsibilities ? cleanGupySummaryBody(cleanResponsibilities) : '') ||
      (cleanPrerequisites ? cleanGupySummaryBody(cleanPrerequisites) : '') ||
      (cleanIntroDesc ? extractGupySummary(cleanIntroDesc) : undefined) ||
      undefined;

    const combinedForMeta = [
      cleanResponsibilities,
      cleanPrerequisites,
      cleanAdditional,
      cleanExperiences,
      cleanIntroDesc,
    ]
      .filter(Boolean)
      .join('\n\n');

    const meta = combinedForMeta ? extractJobMetadataFromText(combinedForMeta) : {};

    return {
      externalId: job.id !== undefined ? String(job.id) : undefined,
      status: typeof job.status === 'string' ? job.status.trim().toLowerCase() : undefined,
      title: job.name?.trim() || undefined,
      company: resolveGupyCompanyName(job.careerPage?.name || job.company?.name, url) || undefined,
      city: city || undefined,
      state: state || undefined,
      locationLabel,
      modality,
      stipend: meta.stipend,
      benefits: meta.benefits,
      schedule: meta.schedule,
      description: combinedForMeta || undefined,
      summary,
      requirements: cleanPrerequisites || undefined,
      url,
    };
  } catch {
    return { url: pageUrl };
  }
}

export const MAX_GUPY_JOB_AGE_DAYS = 90;

export function isGupyJobActive(
  raw: Pick<GupyRawJob, 'publishedDate' | 'applicationDeadline'>,
  nowMs = Date.now(),
): boolean {
  if (raw.applicationDeadline) {
    const deadlineMs = Date.parse(raw.applicationDeadline);
    if (Number.isFinite(deadlineMs) && deadlineMs < nowMs - 24 * 60 * 60 * 1000) {
      return false;
    }
  }
  if (raw.publishedDate) {
    const pubMs = Date.parse(raw.publishedDate);
    if (
      Number.isFinite(pubMs) &&
      nowMs - pubMs > MAX_GUPY_JOB_AGE_DAYS * 24 * 60 * 60 * 1000
    ) {
      return false;
    }
  }
  return true;
}

function toScrapedJob(raw: GupyRawJob): ScrapedJob | null {
  if (!isGupyJobActive(raw)) return null;
  const title = (raw.name ?? '').trim();
  const url = (raw.jobUrl ?? '').trim();
  if (!title || !url) return null;

  const modality = mapGupyModality(raw.workplaceType);
  const city = (raw.city ?? '').trim();
  const state = (raw.state ?? '').trim();
  const locationLabel =
    modality === 'remoto'
      ? city
        ? `Remoto (${city}${state ? ` - ${state}` : ''})`
        : 'Remoto'
      : [city, state].filter(Boolean).join(' - ') || 'Bahia';

  const cleanDescription = raw.description ? normalizeGupyText(raw.description) : undefined;
  const summary = cleanDescription ? extractGupySummary(cleanDescription) : undefined;
  const meta = cleanDescription ? extractJobMetadataFromText(cleanDescription) : {};

  return {
    source: 'gupy',
    sourceLabel: 'Gupy',
    externalId: String(raw.id),
    title,
    company: resolveGupyCompanyName(raw.careerPageName, url),
    city,
    state,
    locationLabel,
    modality,
    stipend: meta.stipend,
    benefits: meta.benefits,
    schedule: meta.schedule,
    description: cleanDescription,
    summary,
    url,
    publishedAt: raw.publishedDate,
    deadlineAt: raw.applicationDeadline,
  };
}

async function fetchGupyPages(baseUrl: string, maxPages: number): Promise<ScrapedJob[]> {
  const collected: ScrapedJob[] = [];
  const limitPages = Math.max(1, Math.min(maxPages, 8));

  for (let page = 1; page <= limitPages; page += 1) {
    const pageUrl = page === 1 ? baseUrl : `${baseUrl}&page=${page}`;
    const res = await fetchText(pageUrl);
    if (!res.ok) {
      throw new Error(`Gupy HTTP ${res.status}`);
    }
    const { jobs, total, limit } = parseGupyNextData(res.text);
    for (const raw of jobs) {
      const mapped = toScrapedJob(raw);
      if (mapped) collected.push(mapped);
    }

    const fetchedSoFar = page * limit;
    if (jobs.length === 0 || fetchedSoFar >= total) {
      break;
    }
    await politeDelay(400, 900);
  }

  return collected;
}

export async function scanGupy(search: SearchSettings): Promise<ScrapedJob[]> {
  const cfg = search.sources.gupy;
  if (!cfg.enabled) return [];

  const deduped = new Map<string, ScrapedJob>();

  const bahiaJobs = await fetchGupyPages(
    'https://portal.gupy.io/job-search/term=estagio&state=Bahia',
    cfg.maxPages,
  );
  for (const job of bahiaJobs) {
    deduped.set(job.externalId, job);
  }

  if (search.includeRemote) {
    await politeDelay(500, 1000);
    const remoteJobs = await fetchGupyPages(
      'https://portal.gupy.io/job-search/term=estagio&workplaceTypes[]=remote',
      Math.min(2, cfg.maxPages),
    );
    for (const job of remoteJobs) {
      deduped.set(job.externalId, job);
    }
  }

  return [...deduped.values()];
}
