// RTCU-NATIVE-SCREEN-LEDGER — when may computer-use leave dry-run (background · drive)?
// Only when all three parts are present: a writable screen ledger (this cell), the supervisor elan
// (RTCU-ELAN-SUPERVISOR) and an input engine (RTCU-NATIVE-INPUT-ENGINE). Any one missing → the refusal stays.
// The provider (computer-use.ts) still refuses every execution mode until it calls this with all three.

export interface ExecutionGateParts {
  /** The screen ledger writer (apps/desktop/src/computer-use-ledger.ts `ScreenLedgerWriter`). */
  readonly ledger?: { canWrite(): boolean } | null;
  /** The attached supervisor elan for this run. */
  readonly supervisor?: object | null;
  /** The native input engine that would perform the actions. */
  readonly inputEngine?: object | null;
}

export type ExecutionGateVerdict = { readonly open: true } | { readonly open: false; readonly reason: string };

export const EXECUTION_GATE_CLOSED_REASON = 'execution modes open after RTCU-NATIVE-SCREEN-LEDGER';

export function computerUseExecutionGate(parts: ExecutionGateParts): ExecutionGateVerdict {
  const missing: string[] = [];
  let writable = false;
  try { writable = !!parts.ledger && parts.ledger.canWrite() === true; } catch { writable = false; }
  if (!writable) missing.push('screen ledger not writable');
  if (!parts.supervisor || typeof parts.supervisor !== 'object') missing.push('supervisor elan missing');
  if (!parts.inputEngine || typeof parts.inputEngine !== 'object') missing.push('input engine missing');
  return missing.length ? { open: false, reason: `${EXECUTION_GATE_CLOSED_REASON}: ${missing.join(', ')}` } : { open: true };
}
