// RTCU-TELEGRAM-RESULT-CARD: the host must explicitly choose the bot and recipient for this run.
// There is no default account, home-channel lookup or fallback to another recipient.
import type { TelegramBot } from '../telegram.js';
import { debug } from '../debug/log.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import policy from '../../graphs/policies/rtcu-telegram-result-card.yaml';
import type { OutputCard } from './output-card-types.js';

export interface TelegramResultTarget {
  readonly bot: Pick<TelegramBot, 'sendMessage'>;
  readonly chatId: number;
  readonly threadId?: number;
}

/** Bounded plain text: one Telegram message, including the blocked-step hand-off. */
export function renderTelegramResultCard(card: OutputCard): string {
  // Telegram sendMessage permits 4096 UTF-16 units; policy can only lower that limit.
  const raw = Number(policy.max_message_chars);
  const limit = Number.isFinite(raw) ? Math.max(512, Math.min(4096, Math.floor(raw))) : 4096;
  const field = (value: string) => {
    const clean = redactSecretText(value).replace(/\s+/g, ' ').trim();
    const budget = Math.floor(limit / 8);
    return clean.length <= budget ? clean : clean.slice(0, budget - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
  };
  const status = card.status === 'done' ? 'Done' : card.status === 'needs-human' ? 'Needs your help' : 'Failed';
  return [
    `${status} · ${field(card.title)}`,
    field(card.result),
    ...(card.evidence.layerDetails ?? []).map(field),
    ...(card.evidence.screenWarning ? [field(card.evidence.screenWarning)] : []),
    ...(card.blocked ? [`Blocked: ${field(card.blocked.what)}`, `Next step: ${field(card.blocked.humanAction)}`] : []),
    `Evidence: ${card.evidence.frameHashes.length} frames · ${field(card.evidence.mode)}`,
    `${card.replay.label}: ${field(card.replay.href)}`,
  ].join('\n');
}

/** Observe the Bot API receipt, never confuse a failed send with a successful run.
 * The local card survives delivery failure. Do not rerun the computer task to notify.
 */
export async function deliverTelegramResultCard(card: OutputCard, target: TelegramResultTarget): Promise<'sent' | 'failed'> {
  let status: 'sent' | 'failed' = 'failed';
  try {
    if (Number.isSafeInteger(target.chatId) && target.chatId !== 0) {
      const receipt = await target.bot.sendMessage(target.chatId, renderTelegramResultCard(card), { threadId: target.threadId });
      if (receipt && Number.isSafeInteger(receipt.messageId) && receipt.messageId > 0) status = 'sent';
    }
  } catch { /* the local card and observation carry the failure */ }
  debug.log('rtcu.telegram-result', status, { ...card.ref, outcome: card.status });
  return status;
}
