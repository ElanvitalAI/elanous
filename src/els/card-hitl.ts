// DESKTOP-SHELL-1 scene 8 (내부 문서 `DESKTOP-APP` §5 1주 #8) — the els control door's person-ask as ONE approval card.
// S: a dangerous shell `do` at the door (control.ts) waits on `HitlAsk`. `els mcp serve` asked only the out-of-band confirm
//    channels, so the desktop Agents row (APPROVAL-ONE-CARD-MANY-SURFACES · #42009) could not answer a door hold.
// C: the desktop answers cards by id from this host's card store (`<state>/hitl/cards`); a second store or a second answer path
//    would split one approval into two.
// Q: how does a door hold become the same card the desktop row, the PWA Agents view and Telegram already answer once?
// A: open one card for the held pane (title = the masked line), wait for its single answer, and race the confirm channels
//    that are wired in this process: the first decision wins, the card is closed for everyone else, expiry is `timeout`
//    (the door audits it and never sends the line — fail closed).
// 세 얼굴 — 관측: the card file and its answer record (surface · by) · 판단 근거: the card store's verifier (id · expiry ·
//    surface · human attestation · once) · 수복과 인계: nobody answers → card closed + `timeout`; card store unwritable →
//    the confirm channels alone answer (today's behaviour), never silent.
import type { CardAnswerRecord, FileApprovalCardStore } from '../hitl/store.js';
import type { HitlAnswer, HitlAsk, HitlRequest } from './control.js';

/** A confirm-channel decision, or null when no channel decided (none wired · all failed · silent). */
export type ConfirmDecision = (request: HitlRequest) => Promise<HitlAnswer | null>;

export interface CardHitlPorts {
  readonly store: Pick<FileApprovalCardStore, 'open' | 'answerOf' | 'close'>;
  /** How long the card stays answerable. */
  readonly ttlMs: number;
  /** One-line, secret-masked card title for the held line. */
  readonly title: (request: HitlRequest) => string;
  /** The confirm channels of this process (Telegram/Pushcut …), raced against the card. */
  readonly confirm?: ConfirmDecision;
  readonly pollMs?: number;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export function cardHitlAsk(ports: CardHitlPorts): HitlAsk {
  return async (request) => {
    const log = ports.log ?? (() => undefined);
    let approvalId: string;
    try {
      approvalId = ports.store.open({ pane: request.target.pane, title: ports.title(request), kind: 'bash', ttlMs: ports.ttlMs }).approvalId;
    } catch (error) {
      log('card-open-failed', { pane: request.target.pane, error: error instanceof Error ? error.message : String(error) });
      return (await ports.confirm?.(request)) ?? 'deny';
    }
    log('card-opened', { approvalId, pane: request.target.pane });
    const expiresAt = Date.now() + ports.ttlMs;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fromCard = new Promise<CardAnswerRecord | 'expired' | null>((resolve) => {
      const tick = (): void => {
        if (stop) { resolve(null); return; }
        let record: CardAnswerRecord | undefined;
        try { record = ports.store.answerOf(approvalId); } catch { record = undefined; }
        if (record) { resolve(record); return; }
        if (Date.now() >= expiresAt) { resolve('expired'); return; }
        // 출처: src/hitl/approval-card-handler.ts — one small file read per second, the same cadence the TUI prompt polls its card.
        timer = setTimeout(tick, ports.pollMs ?? 1_000);
        (timer as { unref?: () => void }).unref?.();
      };
      tick();
    });
    // A confirm channel that decided nothing never ends the race: the card keeps waiting until its own expiry.
    const fromConfirm = ports.confirm ? ports.confirm(request).then((answer) => answer ?? new Promise<never>(() => {})) : new Promise<never>(() => {});
    const first = await Promise.race([
      fromCard.then((record) => ({ source: 'card' as const, record })),
      fromConfirm.then((answer) => ({ source: 'confirm' as const, answer })),
    ]);
    stop = true;
    if (timer) clearTimeout(timer);
    if (first.source === 'confirm') {
      // The channel's answer is the decision; the card closes so a later desktop/Telegram tap is refused.
      const closed = ports.store.close(approvalId, `confirm:${first.answer}`);
      if (!closed.accepted && closed.record && closed.record.surface !== 'closed') return closed.record.approved === true ? 'approve' : 'deny';
      log('card-closed', { approvalId, by: 'confirm', answer: first.answer });
      return first.answer;
    }
    if (first.record === 'expired' || first.record === null) {
      const closed = ports.store.close(approvalId, 'els:door-timeout');
      // An answer that landed in the same instant still counts (the card's single answer wins).
      if (!closed.accepted && closed.record && closed.record.surface !== 'closed') return closed.record.approved === true ? 'approve' : 'deny';
      log('card-closed', { approvalId, by: 'timeout' });
      return 'timeout';
    }
    log('card-answered', { approvalId, surface: first.record.surface, approved: first.record.approved });
    if (first.record.surface === 'closed') return 'timeout';
    return first.record.approved === true ? 'approve' : 'deny';
  };
}

/** The card title for a held door line: `Run: <masked line>` (secrets masked like every approval prompt, one line). */
export function heldLineTitle(request: HitlRequest): string {
  const { maskApprovalCommandSecrets } = require('../tui/seat-approval-policy.js') as typeof import('../tui/seat-approval-policy.js');
  return `Run: ${maskApprovalCommandSecrets(request.text).replace(/\s+/g, ' ').trim()}`;
}
