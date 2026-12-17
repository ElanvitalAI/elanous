// FED-HEALTH-JOINT-LEDGER — the live doors over kit/fed-health-ledger: one post door (ledger row ⊕ the OP/owner line the COS door
// never folds) · GUARDIAN's sweep prescriptions · the Telegram fold (P0 only · fold_min). Fail-soft everywhere: a mail or Telegram
// fault never loses the ledger row (the row is written first).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  appendFedHealthRow, fedHealthLedgerPath, fedHealthLine, fedHealthMailRefs, planFedHealthTelegram, planGuardianPrescriptions,
  readFedHealthPolicy, readFedHealthRows, type FedHealthInput, type FedHealthPolicy, type FedHealthRow,
} from './index.js';

export interface FedHealthPostResult { readonly row: FedHealthRow; readonly fresh: boolean; readonly mailId: number | null }

/** The msg-store provenance key of a ledger row (whitespace-free · ≤ 512). Pure. */
export const fedHealthMailKey = (row: FedHealthRow): string => `fh-mail:${row.id}`.replace(/\s+/gu, '_').slice(0, 512);

/** Mail one ledger row's line to its `to` seat through the msg store of this state root (deduped by the row id) · null = no mail. */
export function mailFedHealthRow(stateRoot: string, row: FedHealthRow): number | null {
  if (!row.to || row.to === row.from) return null;
  try {
    const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
    const { defaultMsgStorePath } = require('../../msg/msg-path.js') as typeof import('../../msg/msg-path.js');
    const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
    const path = defaultMsgStorePath(stateRoot);
    mkdirSync(dirname(path), { recursive: true });
    const store = m.openMsgStore(path);
    try {
      // the msg store's provenance key is one whitespace-free token (a row id carries the subject, which may hold spaces —
      // review r2 scene: an unmatched-subject request was never mailed)
      // compat: a line mailed before fedHealthMailKey carries the bare row id as its key (delta review) — never mail it twice
      const legacy = /^\S{1,512}$/u.test(row.id) ? store.findByProvenanceKey(row.id) : null;
      if (legacy) return legacy.id;
      const w = appendOnce(store, fedHealthMailKey(row), () => ({
        from: row.from, to: row.to!, body: fedHealthLine(row), kind: 'request', intent: 'request', needsAck: true,
        ...(row.severity === 'P0' ? { priority: 0 } : {}),
        ...(row.due ? { deadlineAt: row.due } : {}),
        refs: fedHealthMailRefs(row),
      }));
      return w.mail.id;
    } finally { try { store.close(); } catch { /* closed */ } }
  } catch { return null; }
}

/** The one write door (CLI `eln fed health post` · GUARDIAN · OP · HOURLY-HEAL): ledger row first, then — for mail_kinds — one line
 *  to `to` that the COS door passes (`fed-health:<class>` ref). Throws on a refused row (bad kind · seat · missing due/to). */
export function postFedHealth(stateRoot: string, input: FedHealthInput, now = new Date(), policy = readFedHealthPolicy(),
  deps: { mail?: (stateRoot: string, row: FedHealthRow) => number | null } = {}): FedHealthPostResult {
  if (!policy) throw new Error('fed-health-ledger policy unreadable');
  const { row, fresh } = appendFedHealthRow(stateRoot, policy, input, now);
  // the mail is idempotent per row id (appendOnce provenance key) — a re-post of the same row retries a mail that failed or was
  // cut between the two writes (review core prescription-mail-retry) and never sends a second one
  const mailId = policy.mailKinds.has(row.kind) && row.to && row.to !== row.from ? (deps.mail ?? mailFedHealthRow)(stateRoot, row) : null;
  return { row, fresh, mailId };
}

/** GUARDIAN's sweep (kit/fed-health-sweep recover): one prescribe row per unprescribed observe row → its owner's line. Fail-soft. */
export function guardianPrescribeFedHealth(stateRoot: string, now = new Date(), policy = readFedHealthPolicy(),
  deps: { mail?: (stateRoot: string, row: FedHealthRow) => number | null } = {}): FedHealthRow[] {
  if (!policy) return [];
  try {
    const rows = readFedHealthRows(stateRoot, policy);
    const plans = planGuardianPrescriptions(policy, rows, now);
    const out: FedHealthRow[] = [];
    // retry door: every GUARDIAN prescription is re-mailed until delivered — whatever its age (idempotent by row id · a delivered
    // one is a provenance lookup and a no-op · review r2: an undelivered prescription is never dropped by the lookback)
    for (const r of rows) {
      if (r.kind !== 'prescribe' || r.from !== 'GUARDIAN' || !r.to || r.to === r.from || !policy.mailKinds.has(r.kind)) continue;
      try { (deps.mail ?? mailFedHealthRow)(stateRoot, r); } catch { /* the next sweep retries */ }
    }
    for (const p of plans) {
      try { const r = postFedHealth(stateRoot, p, now, policy, deps); if (r.fresh) out.push(r.row); } catch { /* one row fails alone */ }
    }
    return out;
  } catch { return []; }
}

const telegramStatePath = (stateRoot: string, policy: FedHealthPolicy): string => join(dirname(fedHealthLedgerPath(stateRoot, policy)), 'joint-telegram.json');

/** The Telegram fold: P0 rows not yet sent, at most one card per fold_min · `send` = the Telegram port (default = the report door). */
export async function sendFedHealthTelegram(stateRoot: string, now = new Date(), policy = readFedHealthPolicy(),
  deps: { send?: (text: string) => Promise<boolean> } = {}): Promise<{ sent: boolean; why: string; count: number }> {
  if (!policy) return { sent: false, why: 'policy unreadable', count: 0 };
  const file = telegramStatePath(stateRoot, policy);
  let state: { lastSentAt?: string; sentIds?: string[]; sentThroughSeq?: number } = {};
  try { if (existsSync(file)) state = JSON.parse(readFileSync(file, 'utf8')) as typeof state; } catch { state = {}; }
  const plan = planFedHealthTelegram(policy, readFedHealthRows(stateRoot, policy), state, now);
  if (!plan.send) return { sent: false, why: plan.why, count: 0 };
  const send = deps.send ?? (async (text: string) => {
    const [{ sendTelegramReport }, { getUserConfig }] = await Promise.all([import('../../telegram-report.js'), import('../../user-config.js')]);
    await sendTelegramReport(getUserConfig(), text, { markdown: false, kind: 'op-report' });
    return true;
  });
  let ok = false;
  try { ok = await send(plan.text); } catch { ok = false; }
  if (!ok) return { sent: false, why: 'telegram send failed', count: plan.rows.length };
  const sentIds = [...new Set([...(state.sentIds ?? []), ...plan.rows.map(r => r.id)])].slice(-policy.telegram.sentIdsMax);
  // watermark = the ledger position this send read: every due P0 before it went out now (a send takes all unsent rows) — rows whose
  // id was cut by sent_ids_max stay «sent» through it · rows appended later are after it whatever their `at` (review r2 core)
  const sentThroughSeq = plan.seq;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ lastSentAt: now.toISOString(), sentIds, sentThroughSeq }));
    renameSync(`${file}.tmp`, file);
  } catch { /* the next fold may resend — never lose a P0 */ }
  return { sent: true, why: 'sent', count: plan.rows.length };
}
