import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { landOwned } from '../../../land-graph/train/system-share.js';
import { releaseProbe } from './work-release-seat-path-enoent.js';
import { simWorldScenarios as originalScenes } from './hand-release-finds-the-seat.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56117-PROOF',
  title: 'Isolated work release preserves the claim and HQ worktree',
  async run(ctx) {
    // The probe enters the actual CLI in a disposable home and independently verifies the
    // board and HQ worktree after each invocation, including the missing-seat refusal.
    const hq = releaseProbe('hq', ctx.universeRoot);
    const isolated = releaseProbe('isolated', ctx.universeRoot);
    if (hq.rc !== 0 || hq.status !== 'done' || hq.claim.writer !== 'swapped' || hq.coordinator !== 'OP'
      || hq.worktrees.length !== 1 || hq.worktrees[0].removed !== true || hq.errors.length !== 0
      || isolated.rc !== 1 || isolated.status !== 'partial' || !Array.isArray(isolated.worktrees) || isolated.worktrees.length !== 0
      || isolated.errors.length !== 1 || !isolated.errors[0].includes('no seat directory')) {
      return simWorldFailure(JSON.stringify({ hq, isolated }), 'CLI release isolation and claim disposition');
    }

    // Run the landed #56117 scene without replacing or weakening any of its checks.
    const original = await originalScenes[0]!.run(ctx);
    if (!original.ok) return simWorldFailure(JSON.stringify(original), 'original #56117 assertions');

    // Synthetic reviews and merge are outside devices; landOwned is the real landing door.
    const oldHead = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const repairedHead = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const reads: string[] = [];
    let merges = 0;
    const ports = {
      ledger: (): void => {}, systemSharePct: (): number => 100, unnamedKinds: (): string[] => [], landsLeft: (): number => 1,
      headVerdict: (car: { readonly head: string }): 'green' | 'red' => { reads.push(car.head); return car.head === repairedHead ? 'green' : 'red'; },
      proofOnly: (): null => null,
      land: async (): Promise<{ readonly landed: boolean; readonly detail: string }> => { merges++; return { landed: true, detail: 'merged' }; },
    };
    const old = await landOwned(ports, { pr: 56117, head: oldHead } as never, { checks: FAST_CHECKS, head: oldHead } as never);
    const repaired = await landOwned(ports, { pr: 56117, head: repairedHead } as never, { checks: FAST_CHECKS, head: repairedHead } as never);
    if (old.landed || !String(old.detail).includes('red') || !repaired.landed || merges !== 1
      || reads.length !== 2 || reads[0] !== oldHead || reads[1] !== repairedHead) {
      return simWorldFailure(JSON.stringify({ old, repaired, reads, merges }), 'landing reads repaired head with non-failing review');
    }
    ctx.recorder.event('land-repair-56117', { hq, isolated, original, reads, merges });
    return { ok: true };
  },
}];
