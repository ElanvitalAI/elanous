// ── eln 자리 우편 60초 안전망 (OP 11-17 21:5x · ELN-SEAT-SAY 4) ──
//
// runtime=eln ⊕ autowake 자리는 herdr 타이핑 대신 자기 우편 감시(#38164)로 받는다(`wakeRecipient` → `eln-mail-watch`).
// 그 감시가 죽었거나 막혔을 때만, 우편 뒤 60초 안에 «받음» 구조 신호(seen 이상 영수증 · 완료)가 없으면
// herdr 로 «우편 확인» 한 줄을 한 번 친다(본문·보낸이 0). 한 번 = 원장 표 `msg_mail_fallbacks` 의 (message, recipient) 키.
// 실행은 post 한 프로세스가 띄운 detached 일회성 `eln msg mail-fallback` — 상주 프로세스 0 · 폴링 0(잠 한 번).
import type { Database } from 'bun:sqlite';
import { debug } from '../debug/log.js';
import { canonicalMessageAddress, type MsgStore } from './msg-store.js';

export const MAIL_FALLBACK_MS = 60_000;

export const MSG_MAIL_FALLBACKS_SCHEMA = `CREATE TABLE IF NOT EXISTS msg_mail_fallbacks (
      message_id INTEGER NOT NULL,
      recipient TEXT NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (message_id, recipient)
    )`;

/** Evaluate the recipient's complete receipt history, not the paginated receipt feed. */
function mailDisposition(store: MsgStore, messageId: number, recipient: string): 'received' | 'expired' | 'pending' {
  const status = store.messageStatus(recipient, messageId);
  // A cursor-only ack cannot suppress a fallback for mail already handed to a
  // turn. An ack without a delivered receipt keeps the older suppression rule.
  if (status === null || status === 'done') return 'received';
  const address = canonicalMessageAddress(recipient);
  if (!store.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_receipts'").get())
    return status === 'acked' ? 'received' : 'pending';
  const rows = store.db.query(`SELECT state FROM msg_receipts WHERE message_id = ? AND recipient = ?
    AND state IN ('delivered', 'seen', 'accepted', 'rejected', 'done', 'expired')`).all(messageId, address) as { state: string }[];
  if (status === 'acked' && !rows.some(r => r.state === 'delivered')) return 'received';
  if (rows.some(r => r.state !== 'expired' && r.state !== 'delivered')) return 'received';
  return rows.some(r => r.state === 'expired') ? 'expired' : 'pending';
}

/** Structural «received»: seen or later, or explicit done; cursor-only ack is not processing. Unknown message = received (nothing to knock for). */
export function mailReceived(store: MsgStore, messageId: number, recipient: string): boolean {
  return mailDisposition(store, messageId, recipient) === 'received';
}

/** Claim the one fallback for (message, recipient). False when it was already claimed. */
export function claimMailFallback(db: Database, messageId: number, recipient: string, at: Date): boolean {
  const address = canonicalMessageAddress(recipient);
  return db.transaction(() => {
    db.exec(MSG_MAIL_FALLBACKS_SCHEMA);
    // Older versions stored raw recipient spellings. Honor their claims without rewriting history.
    const previous = db.query('SELECT recipient FROM msg_mail_fallbacks WHERE message_id = ?').all(messageId) as { recipient: string }[];
    for (const row of previous) {
      try { if (canonicalMessageAddress(row.recipient) === address) return false; }
      catch { /* Ignore malformed historical addresses. */ }
    }
    return db.query('INSERT OR IGNORE INTO msg_mail_fallbacks(message_id, recipient, at) VALUES (?, ?, ?)').run(messageId, address, at.toISOString()).changes === 1;
  }).immediate();
}

export type MailFallbackResult = 'received' | 'expired' | 'already-knocked' | 'knocked' | 'knock-failed';

/**
 * SEAT-QUEUE-PRIORITY-LANES ④ (대표 11-30 05:3x «깨움 확인 실패 3회 = 사건 · 주인 = 우편 집사») — consecutive failed safety-net
 * knocks per recipient. A `busy` knock is not a failure (the seat is turning and reads its queue at the next boundary);
 * a received mail or a delivered knock clears the count. At the policy's threshold ONE incident mail goes from the mail
 * steward to its supervisor and the count starts again. The numbers live in steward-mail.yaml `wakeConfirm`.
 */
export const MSG_WAKE_CONFIRM_SCHEMA = `CREATE TABLE IF NOT EXISTS msg_wake_confirm (
      recipient TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      last_message_id INTEGER NOT NULL,
      at TEXT NOT NULL
    )`;
/** The mail steward's voice (graphs/triggers/steward-mail.yaml `voice`) — the incident's sender. */
export const WAKE_CONFIRM_INCIDENT_FROM = 'COS'; // the OP chief of staff (steward-mail · was STEWARD-MAIL until COS-RENAME 11-30)

export interface WakeConfirmPolicy {
  readonly failuresToIncident: number;
  /** Who reads the incident (the steward's supervisor). */
  readonly incidentTo: string;
}

export type WakeConfirmOutcome = { readonly kind: 'cleared' } | { readonly kind: 'counted'; readonly failures: number } | { readonly kind: 'incident'; readonly incidentId: number };

/** Record one safety-net outcome for a recipient. `failed` = a knock that neither landed nor met a busy pane. */
export function noteWakeConfirm(store: MsgStore, input: { recipient: string; messageId: number; failed: boolean; at: Date }, policy: WakeConfirmPolicy): WakeConfirmOutcome {
  const address = canonicalMessageAddress(input.recipient);
  const counted = store.db.transaction((): WakeConfirmOutcome | { readonly kind: 'due'; readonly failures: number } => {
    store.db.exec(MSG_WAKE_CONFIRM_SCHEMA);
    if (!input.failed) {
      store.db.query('DELETE FROM msg_wake_confirm WHERE recipient = ?').run(address);
      return { kind: 'cleared' };
    }
    const row = store.db.query('SELECT failures FROM msg_wake_confirm WHERE recipient = ?').get(address) as { failures: number } | null;
    const failures = (row?.failures ?? 0) + 1;
    if (failures < Math.max(1, policy.failuresToIncident)) {
      store.db.query('INSERT INTO msg_wake_confirm(recipient, failures, last_message_id, at) VALUES (?, ?, ?, ?) ON CONFLICT(recipient) DO UPDATE SET failures = excluded.failures, last_message_id = excluded.last_message_id, at = excluded.at')
        .run(address, failures, input.messageId, input.at.toISOString());
      return { kind: 'counted', failures };
    }
    store.db.query('DELETE FROM msg_wake_confirm WHERE recipient = ?').run(address);
    return { kind: 'due', failures };
  }).immediate();
  if (counted.kind !== 'due') return counted;
  // The post runs after the count transaction (MsgStore.post owns its own IMMEDIATE transaction).
  const failures = counted.failures;
  const incident = store.post({
    from: WAKE_CONFIRM_INCIDENT_FROM, to: policy.incidentTo, kind: 'incident', intent: 'alert',
    refs: ['case:wake-confirm', `seat:${address}`, `mail:${input.messageId}`],
    body: `[우편 집사 · 사건] ${address} 깨움 확인 ${failures}회 연속 실패 — 60초 안전망 노크가 닿지 않았다(busy 아님). 마지막 우편 #${input.messageId}. 확인: eln msg list --to ${address} · els ls`,
  });
  return { kind: 'incident', incidentId: incident.id };
}

export interface MailFallbackDeps {
  openStore: () => MsgStore;
  wake: (address: string, msgId: number, message: { from: string; fallback: true }) => Promise<{ result: string; reason?: string; wake?: string; target?: string }>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  waitMs?: number;
  /** SEAT-QUEUE-PRIORITY-LANES ④ — steward-mail.yaml `wakeConfirm`; absent = no incident counting. */
  wakeConfirm?: WakeConfirmPolicy;
}

export async function runMailFallback(input: { messageId: number; recipient: string; from: string }, deps: MailFallbackDeps): Promise<MailFallbackResult> {
  await (deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms))))(deps.waitMs ?? MAIL_FALLBACK_MS);
  const log = (event: string, data: Record<string, unknown>) => { try { debug.log('msg.fallback', event, { msgId: input.messageId, to: input.recipient, ...data }); } catch { /* fail-open */ } };
  const store = deps.openStore();
  let decision: 'received' | 'expired' | 'already-knocked' | 'claimed';
  try {
    // Serialize receipt/ack writers with the disposition and one-shot claim. A receipt may still
    // arrive after commit and before wake: the external wake itself is not transactional.
    decision = store.db.transaction(() => {
      const disposition = mailDisposition(store, input.messageId, input.recipient);
      if (disposition !== 'pending') return disposition;
      return claimMailFallback(store.db, input.messageId, input.recipient, (deps.now ?? (() => new Date()))()) ? 'claimed' : 'already-knocked';
    }).immediate();
  } finally { store.close(); }
  const confirm = (failed: boolean): void => {
    if (!deps.wakeConfirm) return;
    try {
      const store = deps.openStore();
      try {
        const noted = noteWakeConfirm(store, { recipient: input.recipient, messageId: input.messageId, failed, at: (deps.now ?? (() => new Date()))() }, deps.wakeConfirm);
        if (noted.kind !== 'cleared') log(noted.kind === 'incident' ? 'wake-confirm-incident' : 'wake-confirm-failed', noted);
      } finally { store.close(); }
    } catch (error) { log('wake-confirm-note-failed', { error: error instanceof Error ? error.message : String(error) }); }
  };
  if (decision !== 'claimed') { log(decision, {}); if (decision === 'received') confirm(false); return decision; }
  try {
    const outcome = await deps.wake(input.recipient, input.messageId, { from: input.from, fallback: true });
    if (outcome.result === 'injected' && outcome.wake === 'els') {
      try {
        const receipts = deps.openStore();
        try { receipts.recordReceipt({ messageId: input.messageId, recipient: input.recipient, state: 'delivered', source: 'cli', evidence: outcome.target ?? 'els:unknown' }); }
        finally { receipts.close(); }
      } catch (error) { log('receipt-failed', { error: error instanceof Error ? error.message : String(error) }); }
    }
    log(outcome.result === 'injected' ? 'knocked' : 'knock-failed', { result: outcome.result, reason: outcome.reason ?? null });
    // A busy pane is alive (it reads the queue at its next boundary): neither a failure nor a confirmation.
    if (outcome.result !== 'busy') confirm(outcome.result !== 'injected');
    return outcome.result === 'injected' ? 'knocked' : 'knock-failed';
  } catch (error) {
    log('knock-failed', { error: error instanceof Error ? error.message : String(error) });
    confirm(true);
    return 'knock-failed';
  }
}

/** Start the one-shot detached checker with the running CLI entry (the post returns at once). */
/** The checker's argv: the running interpreter ⊕ the running CLI entry ⊕ `msg mail-fallback …` (pure — the test pins it). */
export function mailFallbackSpawnArgv(input: { messageId: number; recipient: string; from: string }, runtime: { execPath: string; entry: string }): string[] {
  return [runtime.execPath, runtime.entry, 'msg', 'mail-fallback', '--msg', String(input.messageId), '--to', input.recipient, '--from', input.from];
}

/**
 * Start the one-shot detached checker with the running CLI entry (the post returns at once). Returns whether it started.
 * #38285 REVIEW ①: without a CLI entry (`process.argv[1]`) the safety net cannot start — that is logged, never silent.
 */
export function spawnMailFallback(
  input: { messageId: number; recipient: string; from: string },
  runtime: { execPath?: string; entry?: string | undefined; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const entry = 'entry' in runtime ? runtime.entry : process.argv[1];
  if (!entry) {
    try { debug.log('msg.fallback', 'spawn-skipped', { msgId: input.messageId, to: input.recipient, reason: 'no-cli-entry' }, { level: 'warn' }); }
    catch { /* fail-open */ }
    return false;
  }
  const child = Bun.spawn(mailFallbackSpawnArgv(input, { execPath: runtime.execPath ?? process.execPath, entry }), {
    detached: true, stdio: ['ignore', 'ignore', 'ignore'], env: runtime.env ?? process.env,
  });
  (child as unknown as { unref?: () => void }).unref?.();
  return true;
}
