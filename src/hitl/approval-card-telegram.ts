// APPROVAL-ONE-CARD-MANY-SURFACES — the Telegram surface of an approval card. The Nexus HITL bot posts each new card of this
// host (`<state>/hitl/cards`) to the owner chat with Approve/Reject buttons; a tap answers the card through the same single
// answer door as the desktop and the TUI (FileApprovalCardStore.answer · surface «telegram»). The human attestation is the
// owner chat: a tap from any other chat is refused. When the card is answered or closed anywhere, or its waiting time
// is over, the message loses its buttons and says so — one card, closed everywhere. Event driven (fs.watch on the card directory and one timer
// for the end of each card), no poller.
import { readdirSync } from 'node:fs';
import { liveWatch, type LiveWatcher } from '../util/live-watch.js';
import type { TelegramBot, TgCallbackQuery } from '../telegram.js';
import { isApprovalId, type ApprovalCard, type CardAnswerOutcome, type CardAnswerRecord, type FileApprovalCardStore } from './store.js';

export const CARD_CALLBACK_PREFIX = 'elanous-card';

export function parseCardCallback(data: string): { readonly approvalId: string; readonly approved: boolean } | null {
  const [prefix, approvalId, decision, ...rest] = data.split(':');
  if (prefix !== CARD_CALLBACK_PREFIX || rest.length > 0 || !isApprovalId(approvalId)) return null;
  if (decision !== 'yes' && decision !== 'no') return null;
  return { approvalId, approved: decision === 'yes' };
}

/** What the message of a card says when nobody answered in time. */
export const EXPIRED_LINE = 'Expired — the waiting time is over';

/** Where a settled card was answered, as one line for the message and the tap toast. */
export function settledLine(record: CardAnswerRecord): string {
  if (record.surface === 'closed') return 'Closed in its terminal';
  const verdict = record.approved ? 'Approved' : 'Rejected';
  const where = record.surface === 'tui' ? 'in its terminal' : record.surface === 'desktop' ? 'on the desktop' : 'on Telegram';
  return `${verdict} ${where}`;
}

/** One tap → one answer attempt. The owner chat is the attestation; other chats are refused before the store. */
export function answerCardFromTelegram(store: Pick<FileApprovalCardStore, 'answer'>, q: Pick<TgCallbackQuery, 'chatId' | 'userId' | 'data'>, ownerChatId: number): { readonly outcome: CardAnswerOutcome | null; readonly toast: string } {
  const parsed = parseCardCallback(q.data);
  if (!parsed) return { outcome: null, toast: 'Unknown approval' };
  if (q.chatId !== ownerChatId) return { outcome: { accepted: false, reason: 'not-human' }, toast: 'Not allowed from this chat' };
  const outcome = store.answer({ approvalId: parsed.approvalId, approved: parsed.approved, surface: 'telegram', by: `telegram:${q.userId}` });
  if (outcome.accepted) return { outcome, toast: parsed.approved ? 'Approved ✓' : 'Rejected ✗' };
  if (outcome.record) return { outcome, toast: `Already answered — ${settledLine(outcome.record)}` };
  if (outcome.reason === 'expired') return { outcome, toast: 'This approval has expired' };
  return { outcome, toast: 'Could not answer this approval' };
}

export interface TelegramCardRelayOpts {
  readonly bot: Pick<TelegramBot, 'onCallbackQuery' | 'answerCallbackQuery' | 'sendInlineKeyboard' | 'editMessageText' | 'clearMessageReplyMarkup'>;
  readonly chatId: number;
  readonly store: Pick<FileApprovalCardStore, 'answer' | 'card' | 'answerOf'>;
  /** The card directory to watch; omitted = no watcher (tests call `cardOpened` / `cardSettled`). */
  readonly dir?: string;
  readonly now?: () => number;
  /** Run once after `ms`; returns how to call it off. */
  readonly after?: (ms: number, run: () => void) => () => void;
  readonly log?: (msg: string) => void;
}

export interface TelegramCardRelay {
  /** Post a newly opened card (idempotent per id). */
  cardOpened(card: ApprovalCard): Promise<void>;
  /** Close the card's message once it is answered or closed anywhere. */
  cardSettled(approvalId: string): Promise<void>;
  stop(): void;
}

export function createTelegramCardRelay(opts: TelegramCardRelayOpts): TelegramCardRelay {
  const now = opts.now ?? Date.now;
  const log = opts.log ?? (() => undefined);
  const after = opts.after ?? ((ms: number, run: () => void) => { const timer = setTimeout(run, ms); timer.unref?.(); return () => clearTimeout(timer); });
  const posted = new Map<string, number | undefined>();
  const settled = new Set<string>();
  const ends = new Map<string, () => void>();

  const cardSettled = async (approvalId: string): Promise<void> => {
    if (settled.has(approvalId) || !posted.has(approvalId)) return;
    const record = opts.store.answerOf(approvalId);
    if (!record) return;
    // While the post is in flight there is no message id yet: cardOpened re-checks once the post returns.
    const messageId = posted.get(approvalId);
    if (messageId === undefined) return;
    await finish(approvalId, messageId, settledLine(record));
  };

  const finish = async (approvalId: string, messageId: number, line: string): Promise<void> => {
    settled.add(approvalId);
    ends.get(approvalId)?.(); ends.delete(approvalId);
    try { await opts.bot.editMessageText(opts.chatId, messageId, line); } catch { /* message gone */ }
    try { await opts.bot.clearMessageReplyMarkup(opts.chatId, messageId); } catch { /* message gone */ }
  };

  /** Nobody answered in time: the store refuses every later answer, so the message must not offer one. An answer that came first wins. */
  const cardExpires = async (card: ApprovalCard): Promise<void> => {
    ends.get(card.approvalId)?.(); ends.delete(card.approvalId);
    await cardSettled(card.approvalId);
    const messageId = posted.get(card.approvalId);
    if (settled.has(card.approvalId) || messageId === undefined) return;
    if (now() >= card.expiresAt) return finish(card.approvalId, messageId, EXPIRED_LINE);
    ends.set(card.approvalId, after(card.expiresAt - now(), () => { void cardExpires(card); }));
  };

  const unsubscribe = opts.bot.onCallbackQuery(async (q) => {
    if (!q.data.startsWith(`${CARD_CALLBACK_PREFIX}:`)) return;
    const { outcome, toast } = answerCardFromTelegram(opts.store, q, opts.chatId);
    try { await opts.bot.answerCallbackQuery(q.id, { text: toast }); } catch { /* toast is best effort */ }
    const parsed = parseCardCallback(q.data);
    if (parsed && outcome && (outcome.accepted || outcome.record)) await cardSettled(parsed.approvalId);
    else if (parsed && outcome && !outcome.accepted && outcome.reason === 'expired') { const card = opts.store.card(parsed.approvalId); if (card) await cardExpires(card); }
  });

  const cardOpened = async (card: ApprovalCard): Promise<void> => {
    if (posted.has(card.approvalId) || !card.surfaces.includes('telegram') || now() >= card.expiresAt) return;
    if (opts.store.answerOf(card.approvalId)) return;
    posted.set(card.approvalId, undefined);
    const who = card.seat ? `${card.seat} asks` : 'An agent asks';
    try {
      const sent = await opts.bot.sendInlineKeyboard(opts.chatId, `${who} for approval\n${card.title}`, [[
        { text: 'Approve', data: `${CARD_CALLBACK_PREFIX}:${card.approvalId}:yes` },
        { text: 'Reject', data: `${CARD_CALLBACK_PREFIX}:${card.approvalId}:no` },
      ]]);
      posted.set(card.approvalId, sent?.messageId);
    } catch (error) { log(`card post failed ${card.approvalId}: ${error instanceof Error ? error.message : String(error)}`); }
    // A card answered or expired while the post was in flight closes right away.
    await cardExpires(card);
  };

  let watcher: LiveWatcher | undefined;
  if (opts.dir) {
    const dir = opts.dir;
    // Every event rescans the directory: some platforms report no file name (or only the temp name of a rename), so the
    // event is a wake-up, the directory is the truth. One readdir per event — no poller.
    const rescan = (): void => {
      let names: string[];
      try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        const m = /^(ap-[a-f0-9]{20})\.(card|answer)\.json$/.exec(name);
        if (!m) continue;
        const id = m[1]!;
        if (m[2] === 'card') { if (!posted.has(id)) { const card = opts.store.card(id); if (card) void cardOpened(card); } }
        else if (posted.has(id) && !settled.has(id)) void cardSettled(id);
      }
    };
    try { watcher = liveWatch(dir, {}, () => rescan()); }
    catch (error) { log(`card watch unavailable: ${error instanceof Error ? error.message : String(error)}`); }
  }

  return {
    cardOpened,
    cardSettled,
    stop: () => { for (const off of ends.values()) off(); ends.clear(); try { watcher?.close(); } catch { /* closed */ } unsubscribe(); },
  };
}
