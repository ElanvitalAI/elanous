// kit/work-pull/claim-for-live — the live ports of the one claim-for door (claim-for.ts): the shared wake ledger
// (seat/wake-ledger defaultWakeLedgerPath) and `eln work next` over the live board (steward/space/work-next-cli
// liveWorkNextDeps). hand-steward's claim-for and steward:hq R1 both call claimForHandLive — never a copy.
import { claimForHand, type ClaimForPorts, type ClaimForResult } from './claim-for.js';

type WorkNextMod = typeof import('../../steward/space/work-next.js');
type WorkNextCliMod = typeof import('../../steward/space/work-next-cli.js');
type WakeLedgerMod = typeof import('../../seat/wake-ledger.js');

export const liveClaimForPorts = (): ClaimForPorts => ({
  claimWake: ({ seat, by, nowMs, lastActivityMs }) => {
    const w = require('../../seat/wake-ledger.js') as WakeLedgerMod;
    const c = w.claimSeatWake(w.defaultWakeLedgerPath(), { seat, by, cell: '-', atMs: nowMs, ...(lastActivityMs !== undefined ? { lastActivityMs } : {}) });
    return c.ok ? { ok: true } : { ok: false, line: c.line, ...(c.prior?.by ? { by: c.prior.by } : {}) };
  },
  workNext: (seat, nowMs) => {
    // work-next-cli imports kit/work-pull — read both at call time.
    const { workNext } = require('../../steward/space/work-next.js') as WorkNextMod;
    const { liveWorkNextDeps } = require('../../steward/space/work-next-cli.js') as WorkNextCliMod;
    const r = workNext(seat, liveWorkNextDeps(seat, { now: nowMs }));
    return r.code === 0 ? { code: 0, cell: r.cell.id, line: `work next${r.from ? ` · from ${r.from}` : ''}`, ...(r.lentTo ? { lentTo: r.lentTo } : {}) } : { code: r.code, line: r.line };
  },
});

/** The live door for `seat` (wake ledger ⊕ `eln work next`). */
export function claimForHandLive(seat: string, input: { by: string; nowMs?: number; lastActivityMs?: number | null }): ClaimForResult {
  return claimForHand(seat, { by: input.by, nowMs: input.nowMs ?? Date.now(), ...(input.lastActivityMs !== undefined ? { lastActivityMs: input.lastActivityMs } : {}) }, liveClaimForPorts());
}

/** The caller's wake after a door claim — the ledger is already claimed, so this only types into the hand's tab. */
export async function wakeClaimedHand(seat: string, mailId: number, from: string): Promise<string> {
  try {
    const { wakeRecipient } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
    const woke = await wakeRecipient(seat, mailId, { from, kind: 'assign' });
    return `wake ${woke.result}${woke.reason ? ` (${woke.reason})` : ''}`;
  } catch (e) { return `wake failed (${(e instanceof Error ? e.message : String(e)).slice(0, 80)})`; }
}
