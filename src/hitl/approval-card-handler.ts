// APPROVAL-ONE-CARD-MANY-SURFACES — the asking side: an approval prompt in an eln TUI that runs in an els pane opens ONE card
// (FileApprovalCardStore) carrying its pane id, keeps its own keyboard prompt up, and takes whichever answer comes first —
// the keyboard (recorded on the card as surface «tui») or another surface's answer on the card (desktop · Telegram), in
// which case the keyboard prompt is closed. A prompt that ends without a decision (timeout · cancel) closes the card, so a
// late answer elsewhere is refused. Nothing is typed into the pane: els keeps refusing machine input on it (core.ts).
import { APPROVAL_APPROVED, type ApprovalOutcome } from '../graph-runner/approval-outcome.js';
import type { CardAnswerRecord, FileApprovalCardStore } from './store.js';

export type LocalApprovalHandler = (command: string, callId: string, kind: 'bash' | 'graph', windowMs?: number) => Promise<ApprovalOutcome>;

export interface ApprovalCardPorts {
  readonly store: Pick<FileApprovalCardStore, 'open' | 'answer' | 'answerOf' | 'close'>;
  /** The els pane this process runs in (ELANOUS_ELS_PANE). */
  readonly pane: string;
  readonly seat?: string;
  readonly local: LocalApprovalHandler;
  /** Close the keyboard prompt once another surface answered. */
  readonly cancelLocal: (callId: string) => void;
  /** How long the card stays answerable when the request names no window (the keyboard prompt's own window). */
  readonly ttlMs: (windowMs?: number) => number;
  /** One-line, secret-masked title for the card. */
  readonly title: (command: string, kind: 'bash' | 'graph') => string;
  readonly log: (event: string, data: Record<string, unknown>) => void;
  /** The TUI status line: after another surface answered, it says where (the closed prompt's own «cancelled» line is wrong). */
  readonly setStatus?: (line: string) => void;
  readonly pollMs?: number;
}

const answeredLine = (record: CardAnswerRecord): string =>
  `${record.approved === true ? 'Approved' : 'Rejected'} ${record.surface === 'desktop' ? 'on the desktop' : record.surface === 'telegram' ? 'on Telegram' : 'here'} (approval card)`;

const outcomeOf = (record: CardAnswerRecord): ApprovalOutcome => record.approved === true ? APPROVAL_APPROVED : { approved: false, reason: 'declined' };

export function withApprovalCard(ports: ApprovalCardPorts): LocalApprovalHandler {
  return async (command, callId, kind, windowMs) => {
    let approvalId: string;
    try {
      approvalId = ports.store.open({ pane: ports.pane, ...(ports.seat ? { seat: ports.seat } : {}), title: ports.title(command, kind), kind, ttlMs: ports.ttlMs(windowMs) }).approvalId;
    } catch (error) {
      // Never silent, never blocking: without a card the keyboard prompt alone answers (today's behaviour).
      ports.log('card-open-failed', { callId, error: error instanceof Error ? error.message : String(error) });
      return ports.local(command, callId, kind, windowMs);
    }
    ports.log('card-opened', { callId, approvalId, pane: ports.pane, kind });
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): CardAnswerRecord | undefined => { try { return ports.store.answerOf(approvalId); } catch { return undefined; } };
    const fromCard = new Promise<CardAnswerRecord | null>((resolve) => {
      const tick = (): void => {
        if (stop) { resolve(null); return; }
        const record = read();
        if (record && record.surface !== 'closed') { resolve(record); return; }
        // 출처: one small file read per second — a desktop/Telegram tap shows on the pane within a second (the seat-approval
        // receipts poll, #38163 · 5 s, is for mail).
        timer = setTimeout(tick, ports.pollMs ?? 1_000);
        (timer as { unref?: () => void }).unref?.();
      };
      tick();
    });
    const fromKeyboard = ports.local(command, callId, kind, windowMs);
    const first = await Promise.race([
      fromKeyboard.then((outcome) => ({ source: 'keyboard' as const, outcome })),
      fromCard.then((record) => record === null ? null : { source: 'card' as const, record }),
    ]);
    stop = true;
    if (timer) clearTimeout(timer);
    if (first?.source === 'card') {
      ports.cancelLocal(callId);
      ports.setStatus?.(answeredLine(first.record));
      ports.log('card-answered', { callId, approvalId, surface: first.record.surface, approved: first.record.approved });
      return outcomeOf(first.record);
    }
    const keyboard = first?.source === 'keyboard' ? first.outcome : await fromKeyboard;
    const decided = keyboard.approved || keyboard.reason === 'declined';
    const settled = decided
      ? ports.store.answer({ approvalId, approved: keyboard.approved, surface: 'tui', by: 'tui:keyboard' })
      : ports.store.close(approvalId, 'tui:prompt-ended');
    if (!settled.accepted && settled.record && settled.record.surface !== 'closed') {
      // Another surface's answer landed on the card before the keyboard's: the first answer is the card's answer.
      ports.setStatus?.(answeredLine(settled.record));
      ports.log('card-answered', { callId, approvalId, surface: settled.record.surface, approved: settled.record.approved, keyboardLate: true });
      return outcomeOf(settled.record);
    }
    // The keyboard is the pane's own human answer; a card that expired a moment before it is simply closed for the others.
    if (!settled.accepted && settled.reason === 'expired') ports.store.close(approvalId, 'tui:prompt-ended');
    ports.log(decided ? 'card-answered' : 'card-closed', { callId, approvalId, surface: 'tui', approved: keyboard.approved });
    return keyboard;
  };
}
