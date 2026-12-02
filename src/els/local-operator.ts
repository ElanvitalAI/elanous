// Local operator door (CEO 11-24 «불필요한 보안 강화 금지»): same host + same OS user = trusted.
// No key file, no parent-process check — only the kernel peer UID and one audit line per call.
import { appendAuditLine } from '../kit/audit-ledger/index.js';
import { join } from 'node:path';

// TRUST-RELAX (대표 12-01): grep and tile-frame read the same screen as `read` — non-destructive, same door.
export const LOCAL_OPERATOR_OPS: readonly string[] = ['read', 'status', 'send', 'grep', 'tile-frame'];

/**
 * TRUST-RELAX (대표 11-23 «파괴 명령만 확인» ⊕ 12-01): the ops a local-operator FALLBACK (a same-uid caller that presented a pane
 * token it could not prove) may not do without a person — they end a PTY or type raw into a pane (the irreversible
 * class of the 대표 11-23 «파괴 명령만 확인» rule). Everything else (read · ls · new · loop open · baton take/return · queued
 * `send`) goes through. Pure data.
 */
export const OPERATOR_FALLBACK_REFUSED: ReadonlySet<string> = new Set(['close', 'close-tab', 'close-workspace', 'interrupt', 'input', 'input-line', 'do', 'send-verified', 'attach', 'eln-attach', 'side-shell', 'eln-input']);

export function operatorFallbackRefusal(op: string): string | undefined {
  return OPERATOR_FALLBACK_REFUSED.has(op)
    ? `els: ${op} refused — it ends a PTY or types raw into a pane, and this process's pane token could not be proven · queue a line with \`els send\` or ask the person at the els owner terminal`
    : undefined;
}

/** The socket peer's kernel UID must equal the server's own UID; anything else is refused. */
export function localOperatorAllowed(peerUid: number | undefined, serverUid: number | undefined): boolean {
  return peerUid !== undefined && serverUid !== undefined && peerUid === serverUid;
}

export type OperatorAuditEvent = { op: string; pane?: string; uid?: number; pid?: number; chars?: number; result: string };

/** One JSON line per call (who/what). Message text is never written — only its length. Best effort: never blocks a call. */
export function auditOperator(dir: string, event: OperatorAuditEvent): void {
  const { op, pane, uid, pid, chars, result } = event;
  try {
    appendAuditLine(join(dir, 'local-operator-audit.jsonl'),
      JSON.stringify({ time: new Date().toISOString(), op, ...(pane ? { pane } : {}), uid, pid, ...(chars !== undefined ? { chars } : {}), result }) + '\n',
      { mode: 0o600 });
  } catch { /* audit is a record, not a gate */ }
}
