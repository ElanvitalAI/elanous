// OP-WRITE-NO-HQ-GUARD-SPLIT-BRAIN-4 — guard the real `msg post` write path so non-HQ hosts cannot
// silently write to a local mail store instead of forwarding to HQ.
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { debug } from '../debug/log.js';
import { assertHeadquartersLedgerWrite } from '../harness/ledger-write-guard.js';
import { hqFenceDecision, hqLocalHostName, type HqDeps } from '../hq/hq.js';
import { isIsolatedLedgerWriteRoot } from '../hq/ledger-write-target.js';

export class MsgHqGuardError extends Error {
  readonly exitCode = 4;

  constructor(message: string) {
    super(message);
    this.name = 'MsgHqGuardError';
  }
}

export interface MsgLedgerWriteGuardInput {
  readonly hq?: HqDeps;
  readonly customStore?: boolean;
  readonly ledgerRoot?: string;
}

export type MsgLedgerWriteGuardResult =
  | { readonly allowed: true; readonly mode: 'custom-store' | 'isolated' | 'no-lease' }
  | { readonly allowed: true; readonly mode: 'hq'; readonly host: string; readonly headquarters: string; readonly generation: number | null };

function headquartersRefusalMessage(host: string, holder: string | undefined, generation: number | undefined): string {
  const headquarters = holder && holder !== host ? holder : null;
  try {
    assertHeadquartersLedgerWrite(host, headquarters);
  } catch (error) {
    const base = error instanceof Error ? error.message : String(error);
    return `${base} (본부는 ${holder ?? 'unknown'} gen ${generation ?? 'unknown'} — 원장 쓰기는 지금 본부로 보내라)`;
  }
  return `Ledger writes require headquarters; send the request to headquarters. (본부는 ${holder ?? 'unknown'} gen ${generation ?? 'unknown'} — 원장 쓰기는 지금 본부로 보내라)`;
}

/**
 * Verify that `msg post` may write to the target message ledger.
 * - Isolated test universes (`isIsolatedLedgerWriteRoot`) and unguarded custom-store unit seams skip the host lease check.
 * - Operational stores (and any caller passing explicit `hq` deps) require this host to hold the HQ `ledger-cli` lease
 *   (or be in pre-lease bootstrap `no-lease`), failing closed with `MsgHqGuardError` before any local store write.
 */
export function assertMsgPostLedgerWriteAllowed(input: MsgLedgerWriteGuardInput = {}): MsgLedgerWriteGuardResult {
  if (input.customStore && !input.hq) {
    return { allowed: true, mode: 'custom-store' };
  }
  const ledgerRoot = input.ledgerRoot ?? elanousStateRoot();
  if (!input.hq && isIsolatedLedgerWriteRoot(ledgerRoot)) {
    try {
      debug.log('hq.fence', 'skipped-isolated', { root: ledgerRoot, command: 'msg post' });
    } catch { /* observation is fail-soft */ }
    return { allowed: true, mode: 'isolated' };
  }
  const decision = hqFenceDecision('ledger-cli', input.hq);
  if (decision.run) {
    const host = hqLocalHostName(input.hq);
    const headquarters = decision.holder ?? host;
    assertHeadquartersLedgerWrite(host, headquarters);
    return { allowed: true, mode: 'hq', host, headquarters, generation: decision.generation ?? null };
  }
  if (decision.reason === 'no-lease') {
    return { allowed: true, mode: 'no-lease' };
  }
  try {
    debug.log('hq.fence', 'cli-refused', {
      command: 'msg post',
      reason: decision.reason,
      holder: decision.holder,
      generation: decision.generation,
    });
  } catch { /* observation is fail-soft */ }
  const host = hqLocalHostName(input.hq);
  throw new MsgHqGuardError(headquartersRefusalMessage(host, decision.holder, decision.generation));
}
