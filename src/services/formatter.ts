import type { MatchedJob, ScrapedJob, WorkModality } from '../config/types.js';
import { truncateText } from './text-utils.js';

export interface JobTemplateVariables {
  id?: string;
  titulo: string;
  cursos?: string;
  empresa?: string;
  local?: string;
  modalidade?: string;
  bolsa?: string;
  beneficios?: string;
  horario?: string;
  resumo?: string;
  motivo?: string;
  fonte: string;
  link: string;
}

export interface FormattedJobMessage {
  whatsappText: string;
  telegramHtml: string;
}

const TOKEN_VALUES_ORDER: Array<keyof JobTemplateVariables> = [
  'id',
  'titulo',
  'cursos',
  'empresa',
  'local',
  'modalidade',
  'bolsa',
  'beneficios',
  'horario',
  'resumo',
  'motivo',
  'fonte',
  'link',
];

const MODALITY_LABELS: Record<WorkModality, string> = {
  presencial: 'Presencial',
  hibrido: 'Híbrido',
  remoto: 'Remoto',
  nao_informado: 'Não informado',
};

export function formatModalityLabel(modality: WorkModality): string {
  return MODALITY_LABELS[modality] ?? 'Não informado';
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resolveConditionals(template: string, vars: JobTemplateVariables): string {
  // Remove the entire line (including newline) when a standalone conditional evaluates empty
  const withoutEmptyLines = template.replace(
    /^[ \t]*\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}[ \t]*(?:\r?\n|$)/gm,
    (_, key: string, inner: string) => {
      const value = vars[key as keyof JobTemplateVariables];
      return value && value.trim() ? `${inner}\n` : '';
    },
  );

  return withoutEmptyLines.replace(
    /\{\{#(\w+)\}\}([\s\S]*?)\{\{\/\1\}\}/g,
    (_, key: string, inner: string) => {
      const value = vars[key as keyof JobTemplateVariables];
      return value && value.trim() ? inner : '';
    },
  );
}

function cleanupBlankLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function renderWhatsAppMarkdown(resolvedTemplate: string, vars: JobTemplateVariables): string {
  let output = resolvedTemplate;
  for (const key of TOKEN_VALUES_ORDER) {
    const val = (vars[key] ?? '').trim();
    output = output.split(`{{${key}}}`).join(val);
  }
  return cleanupBlankLines(output);
}

export function applyTelegramMarkdown(text: string): string {
  let html = escapeTelegramHtml(text);
  html = html.replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
  html = html.replace(/~([^~\n]+)~/g, '<s>$1</s>');
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  html = html.replace(/(^|[\s(>])_([^_\n]+)_/g, '$1<i>$2</i>');
  return html;
}

function renderTelegramHtml(
  resolvedTemplate: string,
  vars: JobTemplateVariables,
  telegramLinkLabel?: string,
): string {
  let html = applyTelegramMarkdown(resolvedTemplate);

  const label = telegramLinkLabel?.trim();
  for (const key of TOKEN_VALUES_ORDER) {
    const rawVal = (vars[key] ?? '').trim();
    const val =
      key === 'link' && label && rawVal.startsWith('http')
        ? `<a href="${escapeTelegramHtml(rawVal)}">${escapeTelegramHtml(label)}</a>`
        : escapeTelegramHtml(rawVal);
    html = html.split(`{{${key}}}`).join(val);
  }

  return cleanupBlankLines(html);
}

export function buildJobTemplateVariables(
  job: Pick<
    ScrapedJob,
    | 'title'
    | 'company'
    | 'locationLabel'
    | 'modality'
    | 'stipend'
    | 'benefits'
    | 'schedule'
    | 'description'
    | 'summary'
    | 'requirements'
    | 'displayCourses'
    | 'sourceLabel'
    | 'url'
  > & { matchedCourses?: string[]; matchReason?: string },
  options?: { showMissingCompensation?: boolean },
): JobTemplateVariables {
  const summarySource = job.summary?.trim()
    ? job.summary.trim()
    : [job.description, job.requirements]
        .filter((v): v is string => Boolean(v && v.trim()))
        .join(' • ');
  const courseList = job.displayCourses?.length ? job.displayCourses : job.matchedCourses;

  return {
    titulo: job.title,
    cursos: courseList?.length ? courseList.join(', ') : undefined,
    empresa: job.company || undefined,
    local: job.locationLabel || undefined,
    modalidade: formatModalityLabel(job.modality),
    bolsa:
      job.stipend ||
      (options?.showMissingCompensation ? 'Não informada na vaga' : undefined),
    beneficios: job.benefits || undefined,
    horario: job.schedule || undefined,
    resumo: summarySource ? truncateText(summarySource, 240) : undefined,
    motivo: job.matchReason?.trim() || undefined,
    fonte: job.sourceLabel,
    link: job.url,
  };
}

function appendMatchReason(
  formatted: FormattedJobMessage,
  rawReason: string | undefined,
  templateUsesToken: boolean,
  enabled?: boolean,
): FormattedJobMessage {
  const reason = rawReason?.trim();
  if (!enabled || !reason || templateUsesToken) return formatted;
  const line = `🎯 *Motivo do envio:* ${reason}`;
  return {
    whatsappText: `${formatted.whatsappText}\n\n${line}`,
    telegramHtml: `${formatted.telegramHtml}\n\n${applyTelegramMarkdown(line)}`,
  };
}

function appendWatermark(
  formatted: FormattedJobMessage,
  rawWatermark?: string,
): FormattedJobMessage {
  const watermark = rawWatermark?.trim();
  if (!watermark) return formatted;

  const urlMatch = watermark.match(/https?:\/\/\S+/i);
  const needle = urlMatch ? urlMatch[0] : watermark;

  const whatsappText = formatted.whatsappText.includes(needle)
    ? formatted.whatsappText
    : `${formatted.whatsappText}\n\n${watermark}`;
  const telegramHtml = formatted.telegramHtml.includes(escapeTelegramHtml(needle))
    ? formatted.telegramHtml
    : `${formatted.telegramHtml}\n\n${applyTelegramMarkdown(watermark)}`;

  return { whatsappText, telegramHtml };
}

export function injectJobShortId(
  whatsappText: string,
  telegramHtml: string,
  shortId: string,
  watermark?: string,
): { whatsappText: string; telegramHtml: string } {
  const tag = shortId.startsWith('#') ? shortId : `#${shortId}`;

  // Replace {{id}} token directly if present
  if (whatsappText.includes('{{id}}') || telegramHtml.includes('{{id}}')) {
    return {
      whatsappText: whatsappText.split('{{id}}').join(tag),
      telegramHtml: telegramHtml.split('{{id}}').join(escapeTelegramHtml(tag)),
    };
  }

  // Already contains this ID tag
  if (whatsappText.includes(tag) && telegramHtml.includes(escapeTelegramHtml(tag))) {
    return { whatsappText, telegramHtml };
  }

  const lineWa = `🆔 *ID:* ${tag}`;
  const lineTg = `🆔 <b>ID:</b> ${escapeTelegramHtml(tag)}`;
  const wmTrimmed = watermark?.trim();

  const insertBeforeFooter = (full: string, line: string, footerRaw?: string): string => {
    if (footerRaw) {
      const urlMatch = footerRaw.match(/https?:\/\/\S+/i);
      const needle = urlMatch ? urlMatch[0] : footerRaw;
      const idx = full.indexOf(needle);
      if (idx > 0) {
        const lineStart = full.lastIndexOf('\n', idx);
        const splitAt = lineStart >= 0 ? lineStart : idx;
        const head = full.slice(0, splitAt).trimEnd();
        const tail = full.slice(splitAt).trimStart();
        return `${head}\n${line}\n\n${tail}`;
      }
    }
    return `${full}\n\n${line}`;
  };

  return {
    whatsappText: whatsappText.includes(tag)
      ? whatsappText
      : insertBeforeFooter(whatsappText, lineWa, wmTrimmed),
    telegramHtml: telegramHtml.includes(escapeTelegramHtml(tag))
      ? telegramHtml
      : insertBeforeFooter(
          telegramHtml,
          lineTg,
          wmTrimmed ? escapeTelegramHtml(wmTrimmed) : undefined,
        ),
  };
}

export function formatJobMessage(
  vars: JobTemplateVariables,
  template: string,
  options?: { telegramLinkLabel?: string; watermark?: string; showMatchReason?: boolean },
): FormattedJobMessage {
  const templateUsesMotivo = template.includes('{{motivo}}');
  const withConditionals = resolveConditionals(template, vars);
  const rendered = {
    whatsappText: renderWhatsAppMarkdown(withConditionals, vars),
    telegramHtml: renderTelegramHtml(withConditionals, vars, options?.telegramLinkLabel),
  };
  const withReason = appendMatchReason(
    rendered,
    vars.motivo,
    templateUsesMotivo,
    options?.showMatchReason,
  );
  return appendWatermark(withReason, options?.watermark);
}

export function decorateMatchedJob(
  job: ScrapedJob,
  matched: Pick<MatchedJob, 'jobKey' | 'matchedCourses' | 'matchedCity' | 'matchReason'>,
  template: string,
  telegramLinkLabel?: string,
  options?: { showMissingCompensation?: boolean; watermark?: string; showMatchReason?: boolean },
): MatchedJob {
  const vars = buildJobTemplateVariables(
    {
      ...job,
      matchedCourses: matched.matchedCourses,
      matchReason: matched.matchReason,
    },
    options,
  );
  const formatted = formatJobMessage(vars, template, {
    telegramLinkLabel,
    watermark: options?.watermark,
    showMatchReason: options?.showMatchReason,
  });
  return {
    ...job,
    ...matched,
    whatsappText: formatted.whatsappText,
    telegramHtml: formatted.telegramHtml,
  };
}
