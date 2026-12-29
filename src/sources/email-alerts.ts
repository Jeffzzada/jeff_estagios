import { load } from 'cheerio';
import { ImapFlow } from 'imapflow';
import type { EmailAlertsSettings, ScrapedJob, SearchSettings } from '../config/types.js';
import { extractJobMetadataFromText } from '../services/compensation.js';
import { emitRuntimeLog } from '../services/runtime-monitor.js';
import { stripHtml } from '../services/text-utils.js';

const JOB_ALERT_URL_PATTERN =
  /https?:\/\/(?:[a-z0-9-]+\.)?(?:linkedin\.com\/(?:comm\/)?jobs\/view|gupy\.io\/job|portal\.ciee\.org\.br\/quero-uma-vaga|nube\.com\.br\/detalhes-vaga|superestagios\.com\.br\/vaga\/\d+|empregare\.com\/(?:(?:pt-br|en-us|es-cl)\/)?(?:vaga-[^\s"'<>)]+|v\d+))[^\s"'<>)]*/gi;

const LINKEDIN_TRACKING_PARAMS = new Set([
  'lipi',
  'midtoken',
  'midsig',
  'trk',
  'trkemail',
  'eid',
  'otptoken',
  'refid',
  'trackingid',
  'position',
  'pagenum',
]);

export function decodeQuotedPrintable(input: string): string {
  const unfolded = input.replace(/=\r?\n/g, '');
  // Decode contiguous =XX byte runs as UTF-8 so Portuguese accents stay intact
  return unfolded.replace(/(?:=[0-9A-F]{2})+/gi, (match) => {
    const hexPairs = match.match(/[0-9A-F]{2}/gi) ?? [];
    const bytes = Uint8Array.from(hexPairs.map((h) => Number.parseInt(h, 16)));
    return Buffer.from(bytes).toString('utf-8');
  });
}

function decodeMimeTransferEncoding(body: string, encoding: string, charset = 'utf-8'): string {
  const enc = encoding.trim().toLowerCase();
  const normCharset = charset.trim().toLowerCase();
  if (enc === 'base64') {
    const clean = body.replace(/\s+/g, '');
    const buf = Buffer.from(clean, 'base64');
    if (normCharset === 'latin1' || normCharset === 'iso-8859-1' || normCharset === 'windows-1252') {
      return buf.toString('latin1');
    }
    return buf.toString('utf-8');
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(body);
  }
  return body;
}

function splitMimeHeadersAndBody(rawPart: string): { headers: string; body: string } | null {
  const crlfIdx = rawPart.indexOf('\r\n\r\n');
  const lfIdx = rawPart.indexOf('\n\n');
  let sepIdx = -1;
  let sepLen = 0;
  if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
    sepIdx = crlfIdx;
    sepLen = 4;
  } else if (lfIdx >= 0) {
    sepIdx = lfIdx;
    sepLen = 2;
  }
  if (sepIdx < 0) return null;
  return {
    headers: rawPart.slice(0, sepIdx),
    body: rawPart.slice(sepIdx + sepLen),
  };
}

function unfoldMimeHeaders(headers: string): string {
  return headers.replace(/\r?\n[ \t]+/g, ' ');
}

function extractMimeHeaderParam(headerLine: string, paramName: string): string | undefined {
  const re = new RegExp(`${paramName}\\s*=\\s*(?:"([^"]+)"|'([^']+)'|([^;\\s]+))`, 'i');
  const m = headerLine.match(re);
  return (m?.[1] || m?.[2] || m?.[3])?.trim();
}

export function decodeMimeMessage(raw: string): { textParts: string[]; htmlParts: string[] } {
  const textParts: string[] = [];
  const htmlParts: string[] = [];

  const visitPart = (partRaw: string, depth: number): void => {
    if (depth > 6 || !partRaw.trim()) return;
    const split = splitMimeHeadersAndBody(partRaw);
    if (!split) return;

    const headers = unfoldMimeHeaders(split.headers);
    const contentTypeMatch = headers.match(/^Content-Type:\s*([^\r\n]+)/im);
    if (!contentTypeMatch) {
      if (depth === 0) {
        textParts.push(decodeQuotedPrintable(split.body));
      }
      return;
    }

    const contentTypeLine = contentTypeMatch[1];
    const mimeType = contentTypeLine.split(';')[0]?.trim().toLowerCase() ?? '';
    const cteMatch = headers.match(/^Content-Transfer-Encoding:\s*([^\r\n]+)/im);
    const encoding = cteMatch?.[1]?.trim() ?? '7bit';
    const charset = extractMimeHeaderParam(contentTypeLine, 'charset') ?? 'utf-8';

    if (mimeType.startsWith('multipart/')) {
      const boundary = extractMimeHeaderParam(contentTypeLine, 'boundary');
      if (!boundary) return;
      const chunks = split.body.split(`--${boundary}`);
      for (let i = 1; i < chunks.length; i += 1) {
        const chunk = chunks[i];
        if (!chunk || chunk.startsWith('--')) continue;
        visitPart(chunk.replace(/^\r?\n/, ''), depth + 1);
      }
      return;
    }

    if (mimeType === 'text/plain') {
      textParts.push(decodeMimeTransferEncoding(split.body, encoding, charset));
    } else if (mimeType === 'text/html') {
      htmlParts.push(decodeMimeTransferEncoding(split.body, encoding, charset));
    }
  };

  // Detect whether raw string looks like an RFC 5322 / MIME email
  if (/^(?:MIME-Version|Content-Type|Received|Delivered-To|From|To|Subject|Date):/im.test(raw)) {
    visitPart(raw, 0);
  }

  if (textParts.length === 0 && htmlParts.length === 0) {
    textParts.push(decodeQuotedPrintable(raw));
  }

  return { textParts, htmlParts };
}

export function cleanEmailJobUrl(rawUrl: string): string {
  const unescaped = rawUrl
    .replace(/&amp;/gi, '&')
    .replace(/[.,;>]+$/, '')
    .trim();
  try {
    const parsed = new URL(unescaped);
    const host = parsed.hostname.toLowerCase();
    if (host.includes('linkedin.com')) {
      const idMatch = parsed.pathname.match(/\/jobs\/view\/(?:[^/]*-)?(\d{6,14})/i);
      if (idMatch?.[1]) {
        return `https://www.linkedin.com/jobs/view/${idMatch[1]}`;
      }
      for (const key of [...parsed.searchParams.keys()]) {
        if (LINKEDIN_TRACKING_PARAMS.has(key.toLowerCase())) {
          parsed.searchParams.delete(key);
        }
      }
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return unescaped;
  }
}

function parseForwardedJobMetadata(
  subject: string,
  from: string,
  plainText: string,
): { title: string; company: string; effectiveFrom: string } {
  let cleanSubject = subject.replace(/^(?:(?:ENC|FWD|RES|RE|FW)\s*:\s*)+/i, '').trim();
  let effectiveFrom = from.trim();

  // Outlook/Gmail forwarded message header inside decoded body
  const fwdFromMatch = plainText.match(/(?:^|\n)\s*(?:De|From):\s*([^\n]{3,120})/i);
  if (fwdFromMatch?.[1] && /linkedin|ciee|nube|gupy|empregare|superest[aá]gios|vagas/i.test(fwdFromMatch[1])) {
    effectiveFrom = fwdFromMatch[1].trim();
  }
  const fwdSubjMatch = plainText.match(/(?:^|\n)\s*(?:Assunto|Subject):\s*([^\n]{3,200})/i);
  if (fwdSubjMatch?.[1] && (!cleanSubject || /^(?:ENC|FWD|RES|RE|FW)\s*:/i.test(subject))) {
    cleanSubject = fwdSubjMatch[1].replace(/^(?:(?:ENC|FWD|RES|RE|FW)\s*:\s*)+/i, '').trim();
  }

  let title = cleanSubject || 'Vaga de Estágio (Alerta de E-mail)';
  let company = effectiveFrom.replace(/\s*<[^>]+>\s*/g, '').trim();

  // Clean personal LinkedIn subject templates:
  // 1. "Jefferson, candidate-se à vaga de Estágio em IA na Líber e mais"
  const applyMatch = cleanSubject.match(
    /(?:candidate-se(?:\s+agora)?\s+[àa]\s+vaga\s+de|novas\s+vagas\s+semelhantes\s+[àa]\s+de)\s+(.+?)\s+na\s+(.+?)(?:\s+e\s+mais.*)?$/i,
  );
  if (applyMatch) {
    title = applyMatch[1].trim();
    company = applyMatch[2].trim();
    return { title, company, effectiveFrom };
  }

  // 2. "It4us Cyber Security está contratando uma pessoa para o cargo de Estágio em Segurança..."
  const hiringMatch = cleanSubject.match(
    /^(.+?)\s+est[aá]\s+contratando(?:\s+uma\s+pessoa\s+para\s+o\s+cargo\s+de|\s+para)?\s+(.+)$/i,
  );
  if (hiringMatch) {
    company = hiringMatch[1].trim();
    title = hiringMatch[2].trim();
    return { title, company, effectiveFrom };
  }

  return { title, company, effectiveFrom };
}

function createSafeImapClient(
  cfg: Pick<EmailAlertsSettings, 'host' | 'port' | 'secure' | 'user' | 'password'>,
  timeouts = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 25_000 },
): ImapFlow {
  const port = Number(cfg.port) || 993;
  const secure = port === 993 ? true : port === 143 ? false : cfg.secure !== false;
  const client = new ImapFlow({
    host: cfg.host.trim(),
    port,
    secure,
    auth: {
      user: cfg.user.trim(),
      pass: cfg.password,
    },
    logger: false,
    connectionTimeout: timeouts.connectionTimeout,
    greetingTimeout: timeouts.greetingTimeout,
    socketTimeout: timeouts.socketTimeout,
  });

  // Critical: without an 'error' listener, ImapFlow crashes the entire Node process on socket/TLS/auth errors
  client.on('error', (err: Error) => {
    emitRuntimeLog('warn', `⚠️ [IMAP] Erro de conexão: ${err.message}`);
  });

  return client;
}

export async function testImapConnection(
  cfg: Pick<EmailAlertsSettings, 'host' | 'port' | 'secure' | 'user' | 'password' | 'mailbox'>,
): Promise<{ ok: true; mailbox: string; totalMessages: number }> {
  const host = (cfg.host ?? '').trim();
  const user = (cfg.user ?? '').trim();
  const password = cfg.password ?? '';
  if (!host || !user || !password) {
    throw new Error('Preencha Host IMAP, E-mail/Usuário e Senha de App antes de testar.');
  }

  const mailbox = (cfg.mailbox ?? '').trim() || 'INBOX';
  const client = createSafeImapClient(
    { host, port: Number(cfg.port) || 993, secure: cfg.secure, user, password },
    { connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 15_000 },
  );

  try {
    await client.connect();
    const lock = await client.getMailboxLock(mailbox);
    try {
      const totalMessages =
        typeof client.mailbox === 'object' && client.mailbox ? client.mailbox.exists : 0;
      return { ok: true, mailbox, totalMessages };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {
      client.close();
    });
  }
}

function detectSourceLabelFromEmail(from: string, subject: string, url: string): string {
  const combined = `${from} ${subject} ${url}`.toLowerCase();
  if (combined.includes('linkedin')) return 'LinkedIn (E-mail)';
  if (combined.includes('ciee')) return 'CIEE (E-mail)';
  if (combined.includes('nube')) return 'Nube (E-mail)';
  if (combined.includes('superestagios')) return 'Super Estágios (E-mail)';
  if (combined.includes('empregare')) return 'Empregare (E-mail)';
  if (combined.includes('gupy')) return 'Gupy (E-mail)';
  return 'Alerta de E-mail';
}

function extractContextWindowAroundUrl(rawDecoded: string, url: string, fallbackText: string): string {
  const idx = rawDecoded.indexOf(url);
  if (idx < 0) return fallbackText.slice(0, 900);
  const start = Math.max(0, idx - 500);
  const end = Math.min(rawDecoded.length, idx + url.length + 500);
  const snippet = stripHtml(rawDecoded.slice(start, end)).trim();
  return snippet.length >= 25 ? snippet.slice(0, 900) : fallbackText.slice(0, 900);
}

function stripEmailBoilerplate(rawText: string): string {
  return rawText
    .replace(/\u034f/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/<\s*https?:\/\/[^>]+>/gi, '')
    // Outlook/Gmail forwarded header block
    .replace(/_{5,}\s*\r?\n[\s\S]*?(?:Assunto|Subject):[^\n]*\r?\n?/i, '')
    // LinkedIn personal recipient footer containing the user's own headline/course!
    .replace(/(?:Este e-mail foi enviado a|This email was sent to)[\s\S]*$/i, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseLocationHint(text: string): {
  city: string;
  state: string;
  locationLabel: string;
  modality: 'remoto' | 'hibrido' | 'presencial' | 'nao_informado';
} {
  const isRemote = /\b(remoto|home office|100% remoto|teletrabalho)\b/i.test(text);
  const isHybrid = /\bh[ií]brid[oa]\b/i.test(text);
  const modality = isRemote ? 'remoto' : isHybrid ? 'hibrido' : 'nao_informado';

  // "Lauro de Freitas, Bahia, Brasil" or "Salvador - BA" or "São Paulo e Região"
  const brMatch = text.match(
    /([A-ZÀ-Ý][a-zà-ÿ]+(?:\s+(?:de|da|do|das|dos|[A-ZÀ-Ý][a-zà-ÿ]+)){0,4})\s*(?:,|[-|\/])\s*(Bahia|BA|S[aã]o Paulo|SP|Rio de Janeiro|RJ|Minas Gerais|MG|Paran[aá]|PR|Santa Catarina|SC|Rio Grande do Sul|RS|Pernambuco|PE|Cear[aá]|CE|Distrito Federal|DF|Goi[aá]s|GO|Alagoas|AL|Sergipe|SE)\b/i,
  );
  if (brMatch) {
    const city = brMatch[1].trim();
    const state = brMatch[2].trim();
    return {
      city,
      state,
      locationLabel: isRemote ? `Remoto (${city} - ${state})` : `${city} - ${state}`,
      modality,
    };
  }
  const regionMatch = text.match(
    /(S[aã]o Paulo|Rio de Janeiro|Belo Horizonte|Curitiba|Porto Alegre|Bras[ií]lia|Recife|Fortaleza|Salvador)\s+e\s+Regi[aã]o/i,
  );
  if (regionMatch) {
    const city = regionMatch[1].trim();
    const isSalvador = /salvador/i.test(city);
    return {
      city,
      state: isSalvador ? 'BA' : '',
      locationLabel: regionMatch[0].trim(),
      modality,
    };
  }
  return {
    city: '',
    state: '',
    locationLabel: isRemote ? 'Remoto' : 'Alerta de E-mail',
    modality,
  };
}

interface ParsedHtmlJobCard {
  cleanUrl: string;
  title?: string;
  company?: string;
  locationText?: string;
  snippet: string;
}

function extractLinkedInCardsFromHtml(decodedHtml: string): Map<string, ParsedHtmlJobCard> {
  const byCleanUrl = new Map<string, ParsedHtmlJobCard>();
  if (!decodedHtml) return byCleanUrl;

  const $ = load(decodedHtml);
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (!/linkedin\.com\/(?:comm\/)?jobs\/view/i.test(href)) return;
    const cleanUrl = cleanEmailJobUrl(href);
    const linkText = $(el).text().replace(/\u034f/g, '').replace(/\s+/g, ' ').trim();
    const containerText = $(el)
      .closest('tr, td, div')
      .text()
      .replace(/\u034f/g, '')
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 420);

    const existing = byCleanUrl.get(cleanUrl) ?? {
      cleanUrl,
      snippet: containerText,
    };

    // Company · Location pattern inside LinkedIn card (e.g. "abler Vagas · Salvador, Bahia, Brasil")
    const compLocMatch = containerText.match(/([^·\n]{2,80}?)\s*·\s*([^·\n]{2,90})/);
    if (compLocMatch) {
      const comp = compLocMatch[1].replace(/^.*?ex-funcion[aá]ri.*$/i, '').trim();
      const loc = compLocMatch[2].trim();
      if (!existing.company && comp && comp.length <= 60 && !/ex-aluno|ex-funcion/i.test(comp)) {
        existing.company = comp;
      }
      if (!existing.locationText && loc && !/ex-aluno|ex-funcion|candidat/i.test(loc)) {
        existing.locationText = loc;
      }
    }

    // Prefer a concise non-boilerplate link text as the job title (ignore "Ver vaga", "Envie sua solicitação", company logo alt)
    const isGenericLink =
      !linkText ||
      linkText.length < 4 ||
      linkText.length > 140 ||
      /^(?:ver vaga|candidatar|envie sua solicita|saiba mais|ver todas)/i.test(linkText);
    if (!isGenericLink && (!existing.title || (existing.title.length < linkText.length && !/·/.test(linkText)))) {
      existing.title = linkText;
    }

    if (containerText.length > existing.snippet.length) {
      existing.snippet = containerText;
    }

    byCleanUrl.set(cleanUrl, existing);
  });

  return byCleanUrl;
}

export function extractJobsFromEmailText(params: {
  uid: number;
  subject: string;
  from: string;
  rawBody: string;
  date?: Date;
}): ScrapedJob[] {
  const mime = decodeMimeMessage(params.rawBody);
  const decodedHtml = mime.htmlParts.join('\n');
  const decodedText = mime.textParts.join('\n');
  const combinedForUrls = `${decodedHtml}\n${decodedText}`.replace(/&amp;/gi, '&');

  const rawUrls = combinedForUrls.match(JOB_ALERT_URL_PATTERN) ?? [];
  const urlPairs: Array<{ raw: string; clean: string }> = [];
  const seenCleanUrls = new Set<string>();
  for (const raw of rawUrls) {
    const clean = cleanEmailJobUrl(raw);
    if (!clean || seenCleanUrls.has(clean)) continue;
    seenCleanUrls.add(clean);
    urlPairs.push({ raw, clean });
    if (urlPairs.length >= 12) break;
  }

  const rawPlain = decodedText.trim() ? decodedText : stripHtml(decodedHtml);
  const plainText = stripEmailBoilerplate(rawPlain);
  const forwarded = parseForwardedJobMetadata(params.subject, params.from, rawPlain);
  const meta = extractJobMetadataFromText(`${forwarded.title}\n${plainText}`);

  if (urlPairs.length === 0) {
    if (!/\b(estagio|estágio|estagiario|estagiário)\b/i.test(`${forwarded.title} ${plainText}`)) {
      return [];
    }
    const loc = parseLocationHint(`${forwarded.title}\n${plainText}`);
    return [
      {
        source: 'email',
        sourceLabel: detectSourceLabelFromEmail(forwarded.effectiveFrom, forwarded.title, ''),
        externalId: `uid:${params.uid}`,
        title: forwarded.title,
        company: forwarded.company,
        city: loc.city,
        state: loc.state,
        locationLabel: loc.locationLabel,
        modality: loc.modality,
        stipend: meta.stipend,
        benefits: meta.benefits,
        schedule: meta.schedule,
        description: plainText.slice(0, 900),
        url: '',
        publishedAt: params.date?.toISOString(),
      },
    ];
  }

  const htmlCards = extractLinkedInCardsFromHtml(decodedHtml);
  const searchBlob = decodedHtml || decodedText;

  return urlPairs.map(({ raw, clean }, idx) => {
    const card = htmlCards.get(clean);
    const contextText =
      card && card.snippet.length >= 15
        ? card.snippet
        : urlPairs.length === 1
          ? plainText.slice(0, 900)
          : stripEmailBoilerplate(
              extractContextWindowAroundUrl(searchBlob.replace(/&amp;/gi, '&'), raw, plainText),
            );
    const cardTitle = card?.title || forwarded.title;
    const cardCompany = card?.company || forwarded.company;
    const loc = parseLocationHint(
      [card?.locationText, cardTitle, contextText].filter(Boolean).join(' • '),
    );
    const localMeta = urlPairs.length === 1 ? meta : extractJobMetadataFromText(contextText);
    const liMatch = clean.match(/linkedin\.com\/jobs\/view\/(\d{6,14})/i);
    const externalId = liMatch?.[1] ? `linkedin:${liMatch[1]}` : `uid:${params.uid}:${idx}`;

    return {
      source: 'email',
      sourceLabel: detectSourceLabelFromEmail(forwarded.effectiveFrom, cardTitle, clean),
      externalId,
      title: cardTitle,
      company: cardCompany,
      city: loc.city,
      state: loc.state,
      locationLabel: loc.locationLabel,
      modality: loc.modality,
      stipend: localMeta.stipend ?? meta.stipend,
      benefits: localMeta.benefits ?? meta.benefits,
      schedule: localMeta.schedule ?? meta.schedule,
      description: contextText,
      url: clean,
      publishedAt: params.date?.toISOString(),
    };
  });
}

export async function scanEmailAlerts(search: SearchSettings): Promise<ScrapedJob[]> {
  const cfg = search.sources.email;
  if (!cfg.enabled || !cfg.host.trim() || !cfg.user.trim() || !cfg.password.trim()) {
    return [];
  }

  const client = createSafeImapClient(cfg);
  const jobs: ScrapedJob[] = [];

  try {
    await client.connect();
    const lock = await client.getMailboxLock(cfg.mailbox || 'INBOX');
    try {
      const since = new Date(Date.now() - 72 * 60 * 60 * 1000);
      const uids = await client.search({ since }, { uid: true });
      const recentUids = Array.isArray(uids) ? uids.slice(-35) : [];

      for (const uid of recentUids) {
        const msg = await client.fetchOne(
          String(uid),
          { envelope: true, source: true },
          { uid: true },
        );
        if (!msg || typeof msg === 'boolean' || !msg.source) continue;

        const subject = msg.envelope?.subject ?? '';
        const from =
          msg.envelope?.from?.map((f) => f.name || f.address).filter(Boolean).join(', ') ?? '';
        const rawBody = msg.source.toString('utf-8');

        const isJobMail =
          /linkedin|ciee|nube|gupy|empregare|superest[aá]gios|est[aá]gio|intern|vaga/i.test(
            `${subject} ${from}`,
          );
        if (!isJobMail) continue;

        const extracted = extractJobsFromEmailText({
          uid,
          subject,
          from,
          rawBody,
          date: msg.envelope?.date,
        });
        jobs.push(...extracted);

        if (cfg.markAsSeen && extracted.length > 0) {
          await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true }).catch(() => {});
        }
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {
      client.close();
    });
  }

  return jobs;
}
