import { randomUUID } from 'node:crypto';
import type { ConfigStore } from '../config/store.js';
import type { DeliveryRecord, JobHistoryItem, MatchedJob } from '../config/types.js';
import { sleep } from '../sources/http.js';
import { emitRuntimeLog } from './runtime-monitor.js';

export interface SentMessageRef {
  messageId?: string;
  remoteJid?: string;
  fromMe?: boolean;
}

export interface TelegramJobSender {
  sendJob(
    chatId: string,
    job: Pick<MatchedJob, 'whatsappText' | 'telegramHtml'>,
  ): Promise<SentMessageRef | void>;
  deleteMessage?(chatId: string, messageId: string): Promise<void>;
}

export interface WhatsAppJobSender {
  sendJob(jid: string, job: Pick<MatchedJob, 'whatsappText'>): Promise<SentMessageRef | void>;
  deleteMessage?(jid: string, messageId: string, fromMe?: boolean): Promise<void>;
  isConnected(): boolean;
}

export interface RemovedSentJobResult {
  removed: JobHistoryItem;
  messageDeletions: Array<{
    channel: 'telegram' | 'whatsapp';
    targetName: string;
    ok: boolean;
    error?: string;
  }>;
}

export class DuplicateJobError extends Error {
  constructor(public readonly jobKey: string, public readonly title: string) {
    super(`Vaga já enviada anteriormente (${jobKey}): "${title}"`);
    this.name = 'DuplicateJobError';
  }
}

export class SendingPausedError extends Error {
  constructor(message = 'Envio de mensagens pausado. Use !retomar (ou o Painel Web) para voltar a enviar.') {
    super(message);
    this.name = 'SendingPausedError';
  }
}

export interface DirectWhatsAppTarget {
  jid: string;
  name: string;
}

export interface DispatchJobRequest {
  job: MatchedJob;
  force?: boolean;
  ignorePause?: boolean;
  sendToTelegram?: boolean;
  sendToWhatsApp?: boolean;
  telegramTargetIds?: string[];
  whatsappTargetJids?: string[];
  directWhatsAppTargets?: DirectWhatsAppTarget[];
}

export class JobDispatcher {
  private dispatchEpoch = 0;
  private readonly sleepWaiters = new Set<() => void>();

  constructor(
    private readonly store: ConfigStore,
    private readonly telegram: TelegramJobSender,
    private readonly whatsapp: WhatsAppJobSender,
  ) {}

  isSendingPaused(): boolean {
    return Boolean(this.store.getConfig().dispatch.sendingPaused);
  }

  getDispatchEpoch(): number {
    return this.dispatchEpoch;
  }

  abortActiveDispatches(): number {
    this.dispatchEpoch += 1;
    for (const wake of this.sleepWaiters) {
      wake();
    }
    this.sleepWaiters.clear();
    return this.dispatchEpoch;
  }

  async pauseSending(): Promise<void> {
    this.abortActiveDispatches();
    const current = this.store.getConfig().dispatch;
    if (!current.sendingPaused) {
      await this.store.updateConfig({
        dispatch: { ...current, sendingPaused: true },
      });
    }
    emitRuntimeLog(
      'warn',
      '🛑 [Envios] Envios de mensagens parados — disparos automáticos e lotes em andamento interrompidos.',
    );
  }

  async resumeSending(): Promise<void> {
    const current = this.store.getConfig().dispatch;
    if (current.sendingPaused) {
      await this.store.updateConfig({
        dispatch: { ...current, sendingPaused: false },
      });
    }
    emitRuntimeLog('info', '▶️ [Envios] Envios de mensagens retomados.');
  }

  async waitUnlessAborted(minMs: number, maxMs = minMs, startEpoch = this.dispatchEpoch): Promise<boolean> {
    if (this.isSendingPaused() || this.dispatchEpoch !== startEpoch) {
      return false;
    }
    const lo = Math.max(0, minMs);
    const hi = Math.max(lo, maxMs);
    const duration = hi === lo ? lo : Math.floor(lo + Math.random() * (hi - lo));
    if (duration <= 0) return true;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.sleepWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, duration);
      timer.unref?.();
      this.sleepWaiters.add(finish);
    });

    return !this.isSendingPaused() && this.dispatchEpoch === startEpoch;
  }

  private assertCanSend(startEpoch: number, ignorePause?: boolean): void {
    if (!ignorePause && (this.isSendingPaused() || this.dispatchEpoch !== startEpoch)) {
      throw new SendingPausedError();
    }
  }

  async dispatch(request: DispatchJobRequest): Promise<JobHistoryItem> {
    const config = this.store.getConfig();
    const { job } = request;
    const startEpoch = this.dispatchEpoch;

    this.assertCanSend(startEpoch, request.ignorePause);

    if (!request.force && this.store.isJobSeen(job.jobKey, config.dispatch.dedupRetentionDays)) {
      throw new DuplicateJobError(job.jobKey, job.title);
    }

    const deliveries: DeliveryRecord[] = [];

    if (request.sendToTelegram !== false) {
      const targets = config.telegram.targets.filter((target) => {
        if (request.telegramTargetIds?.length) {
          return (
            request.telegramTargetIds.includes(target.id) ||
            request.telegramTargetIds.includes(target.chatId)
          );
        }
        return target.enabled;
      });

      for (const target of targets) {
        if (!request.ignorePause && (this.isSendingPaused() || this.dispatchEpoch !== startEpoch)) {
          break;
        }
        try {
          const sentRef = await this.telegram.sendJob(target.chatId, job);
          deliveries.push({
            channel: 'telegram',
            targetId: target.chatId,
            targetName: target.name,
            ok: true,
            messageId: sentRef?.messageId,
            remoteJid: sentRef?.remoteJid ?? target.chatId,
          });
        } catch (error) {
          const errMsg = (error as Error).message;
          emitRuntimeLog('warn', `⚠️ [Telegram] Falha ao enviar para "${target.name}": ${errMsg}`);
          deliveries.push({
            channel: 'telegram',
            targetId: target.chatId,
            targetName: target.name,
            ok: false,
            error: errMsg,
          });
        }
      }
    }

    if (request.sendToWhatsApp !== false) {
      const targets: DirectWhatsAppTarget[] = request.directWhatsAppTargets?.length
        ? request.directWhatsAppTargets
        : config.whatsapp.targets
            .filter((target) => {
              if (request.whatsappTargetJids?.length) {
                return (
                  request.whatsappTargetJids.includes(target.jid) ||
                  request.whatsappTargetJids.includes(target.id)
                );
              }
              return target.enabled;
            })
            .map((t) => ({ jid: t.jid, name: t.name }));

      for (let i = 0; i < targets.length; i += 1) {
        if (!request.ignorePause && (this.isSendingPaused() || this.dispatchEpoch !== startEpoch)) {
          break;
        }
        const target = targets[i];
        try {
          if (!this.whatsapp.isConnected()) {
            throw new Error('WhatsApp não está conectado.');
          }
          const sentRef = await this.whatsapp.sendJob(target.jid, job);
          deliveries.push({
            channel: 'whatsapp',
            targetId: target.jid,
            targetName: target.name,
            ok: true,
            messageId: sentRef?.messageId,
            remoteJid: sentRef?.remoteJid ?? target.jid,
            fromMe: sentRef?.fromMe ?? true,
          });
        } catch (error) {
          const errMsg = (error as Error).message;
          emitRuntimeLog('warn', `⚠️ [WhatsApp] Falha ao enviar para "${target.name}": ${errMsg}`);
          deliveries.push({
            channel: 'whatsapp',
            targetId: target.jid,
            targetName: target.name,
            ok: false,
            error: errMsg,
          });
        }

        if (i < targets.length - 1) {
          const keepGoing = await this.waitUnlessAborted(
            config.dispatch.delayMinMs,
            config.dispatch.delayMaxMs,
            startEpoch,
          );
          if (!keepGoing && !request.ignorePause) break;
        }
      }
    }

    if (
      deliveries.length === 0 &&
      !request.ignorePause &&
      (this.isSendingPaused() || this.dispatchEpoch !== startEpoch)
    ) {
      throw new SendingPausedError();
    }

    const historyItem: JobHistoryItem = {
      id: randomUUID(),
      jobKey: job.jobKey,
      createdAt: new Date().toISOString(),
      source: job.source,
      sourceLabel: job.sourceLabel,
      title: job.title,
      company: job.company,
      locationLabel: job.locationLabel,
      modality: job.modality,
      stipend: job.stipend,
      matchedCourses: job.matchedCourses,
      matchReason: job.matchReason?.trim() || undefined,
      url: job.url,
      whatsappText: job.whatsappText,
      telegramHtml: job.telegramHtml,
      deliveries,
    };

    await this.store.addHistoryItem(historyItem);
    const okCount = deliveries.filter((d) => d.ok).length;
    emitRuntimeLog(
      okCount === deliveries.length ? 'info' : 'warn',
      `🎓 [Vaga Enviada] [${job.sourceLabel}] "${job.title.slice(0, 50)}" (${job.matchedCourses.join(', ')}) → ${okCount}/${deliveries.length} destinos${job.matchReason ? ` | 🎯 ${job.matchReason}` : ''}`,
    );

    if (deliveries.length > 0) {
      await sleep(250);
    }

    return historyItem;
  }

  async removeSentJob(
    historyIdOrQuery: string,
    options?: { deleteMessages?: boolean; removeSeen?: boolean },
  ): Promise<RemovedSentJobResult | null> {
    const query = historyIdOrQuery.trim();
    const history = this.store.getHistory(1000);
    if (history.length === 0) return null;

    let targetItem: JobHistoryItem | undefined;
    if (!query || /^(?:ultima|última|last|1)$/i.test(query)) {
      targetItem = history[0];
    } else {
      targetItem = history.find((h) => h.id === query || h.jobKey === query);
      if (!targetItem) {
        const lower = query.toLowerCase();
        targetItem = history.find(
          (h) =>
            h.title.toLowerCase().includes(lower) ||
            h.company.toLowerCase().includes(lower) ||
            h.id.toLowerCase().startsWith(lower),
        );
      }
    }

    if (!targetItem) return null;

    const messageDeletions: RemovedSentJobResult['messageDeletions'] = [];
    if (options?.deleteMessages !== false) {
      for (const del of targetItem.deliveries ?? []) {
        if (!del.ok || !del.messageId) continue;
        if (del.channel === 'whatsapp' && this.whatsapp.deleteMessage) {
          try {
            if (!this.whatsapp.isConnected()) {
              throw new Error('WhatsApp desconectado.');
            }
            await this.whatsapp.deleteMessage(
              del.remoteJid || del.targetId,
              del.messageId,
              del.fromMe ?? true,
            );
            messageDeletions.push({ channel: 'whatsapp', targetName: del.targetName, ok: true });
          } catch (error) {
            messageDeletions.push({
              channel: 'whatsapp',
              targetName: del.targetName,
              ok: false,
              error: (error as Error).message,
            });
          }
        } else if (del.channel === 'telegram' && this.telegram.deleteMessage) {
          try {
            await this.telegram.deleteMessage(del.remoteJid || del.targetId, del.messageId);
            messageDeletions.push({ channel: 'telegram', targetName: del.targetName, ok: true });
          } catch (error) {
            messageDeletions.push({
              channel: 'telegram',
              targetName: del.targetName,
              ok: false,
              error: (error as Error).message,
            });
          }
        }
      }
    }

    const removed = await this.store.removeHistoryItem(targetItem.id, {
      removeSeen: options?.removeSeen,
    });
    if (!removed) return null;

    const delOk = messageDeletions.filter((d) => d.ok).length;
    emitRuntimeLog(
      'info',
      `🗑️ [Vaga Removida] "${removed.title.slice(0, 50)}" removida do histórico (${delOk}/${messageDeletions.length} mensagens apagadas nos grupos).`,
    );

    return { removed, messageDeletions };
  }
}
