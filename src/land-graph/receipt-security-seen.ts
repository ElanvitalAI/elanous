// RECEIPT-SOURCE-REGATE (12-06 12:4x · land refusal #1 «Receipt source could not be verified» 110–190/h · 38 heads, 12 of them 13–22×/h):
// S: every admission (land tick · train intake · review-waiver run · review-gate) of a head whose receipt the security check refuses
//    appended one `receipt.security-repair` row. The rows counted checks, not stuck heads — the refusal KPI ranked the noise first.
// C: the verdict only changes when the receipt bytes, the head or the verdict change; the KPI needs each stuck head once a window.
// Q: how does the ledger say «this head is stuck» without one row per check?
// A: one row per (PR · head · event) per `receipt_security_event_repeat_min` (train-manager agent.yaml) — a tiny seen-map next
//    to the ledger, read · appended · recorded under one O_EXCL lock (processes share the state root). The key is recorded only
//    after its row was appended (the row still carries its why). Fail-open: an unreadable map or a lock that cannot be taken writes the row.
//
// 세 얼굴: 관측 = land-graph ledger `receipt.security-repair` rows (≤ 1 per head per window) ⊕ `<stateRoot>/land-graph/receipt-security-seen.json`
//   / 판단 근거 = the verdict key (PR · head · event) and the window / 수복과 인계 = the land tick's one security re-gate per head
//   (land-desk rehomeDesk · desk regate token) — the next receipt carries its source digest and the rows stop.
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendLedger, landHome } from './land-graph.js';

const LOCK_WAIT_MS = 500;    // not-policy: a lock wait bound (the critical section is one small file read/write)
const LOCK_STALE_MS = 30_000; // not-policy: a holder dead this long is broken (same rule as the gate desk store)

function withFileLock<T>(lock: string, fn: () => T, onBusy: () => T): T {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      closeSync(fd);
      break;
    } catch {
      // Every failure path is bounded by the wait: an unwritable dir / a vanished lock never spins forever (→ fail-open).
      if (Date.now() > until) return onBusy();
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true }); } catch { /* retry until the wait ends */ }
      Bun.sleepSync(5);
    }
  }
  try { return fn(); } finally { rmSync(lock, { force: true }); }
}

/** Append the row via `append` unless the same key was appended inside the window · returns whether it appended.
 *  `repeatMs` ≤ 0 or NaN = always append (no window declared). The key is recorded only after `append` returned. */
export function appendReceiptSecurityEventOnce(file: string, key: string, nowMs: number, repeatMs: number, append: () => void): boolean {
  if (!(repeatMs > 0)) { append(); return true; }
  try { mkdirSync(dirname(file), { recursive: true }); } catch { /* unusable dir → the lock wait fails open */ }
  return withFileLock(`${file}.lock`, () => {
    let seen: Record<string, number> = {};
    try {
      const j: unknown = JSON.parse(readFileSync(file, 'utf8'));
      if (j && typeof j === 'object' && !Array.isArray(j)) seen = j as Record<string, number>;
    } catch { /* first run or unreadable → write */ }
    const last = seen[key];
    if (typeof last === 'number' && nowMs - last >= 0 && nowMs - last < repeatMs) return false;
    append();
    const next: Record<string, number> = {};
    for (const [k, at] of Object.entries(seen)) if (typeof at === 'number' && nowMs - at < repeatMs) next[k] = at;
    next[key] = nowMs;
    try {
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(next));
      renameSync(tmp, file);
    } catch { /* observation only: the row was written */ }
    return true;
  }, () => { append(); return true; });
}

export type ReceiptSecurityResult = { readonly kind: 'refetched' } | { readonly kind: 'repair'; readonly why: string };
/** The live `onReceiptSecurity` sink (src/cli/land-graph-cli.ts liveReviewHoldFor): `receipt.security-*` ledger rows, one per
 *  (PR · head · verdict) per window — a changed why inside the window is not a new row. */
export function receiptSecurityLedgerSink(stateRoot: string, repeatMs: () => number, nowMs: () => number = Date.now) {
  return (pr: number, head: string, result: ReceiptSecurityResult): void => {
    const event = result.kind === 'repair' ? 'receipt.security-repair' : 'receipt.security-refetched';
    const why = result.kind === 'repair' ? result.why : '';
    const at = nowMs();
    appendReceiptSecurityEventOnce(join(landHome(stateRoot), 'receipt-security-seen.json'), `${pr}:${head}:${event}`, at, repeatMs(),
      () => appendLedger(stateRoot, { at: new Date(at).toISOString(), mode: 'live', pr, head, event, ...(why ? { why } : {}) }));
  };
}
