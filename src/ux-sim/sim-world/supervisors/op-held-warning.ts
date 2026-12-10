import { hasCoordinatorAuthority, loadPullPolicy } from '../../../kit/work-pull/index.js';
import { boardOf, renderWorldBlock, type WorldFacts } from '../../../op-world/op-world.js';
import { boardLens, renderLensLines, type LensFacts } from '../../../op-world/world-lens.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { workNext, type WorkNextDeps } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-WORLD-OPHELD-WARNING-WRONG',
  title: 'World reports OP ownership without discouraging eligible hand pulls',
  async run(ctx) {
    const now = new Date('2026-12-07T00:00:00Z');
    const version = '0.4.7';
    const seat = 'TC-H-SIM';
    const cell: ChecklistItem = {
      id: 'SIM-OP-READY', title: 'Ready OP board cell', status: 'yellow', owner: 'OP',
      updatedAt: '2026-12-06T00:00:00Z', updatedBy: 'OP', doneCriterion: 'Verify the claim',
    };
    const policy = loadPullPolicy();
    let writer: string | null = null;
    const deps: WorkNextDeps = {
      now: () => now.getTime(), version, cells: () => [cell],
      scopeOf: (name) => name === seat ? 'TC' : 'OP',
      isCoordinator: (name) => name === 'OP' && hasCoordinatorAuthority(1, policy),
      lastActiveMs: () => undefined,
      swap: () => { throw new Error('The claim must preserve coordinator ownership'); },
      setWriter: (_id, input) => {
        if (input.expectedOwner !== cell.owner || input.expectedWriter !== writer) return { outcome: 'lost' };
        writer = input.to;
        return { outcome: 'swapped' };
      },
      policy: () => policy,
      record: (row) => ctx.recorder.event('work-next', row),
    };
    const world: WorldFacts = {
      release: null, board: boardOf([cell], now).board, graph: null, org: null,
      rate: null, handsOpen: null, coach: null,
    };
    const lens: LensFacts = {
      at: now.toISOString(), board: boardLens(version, [cell], now), prevBoard: null,
      land: null, pool: null, mail: null, hands: null, commitments: null, holds: null,
      supervisors: null, world: null, unmeasured: [],
    };
    const cards = [renderWorldBlock(world, now), renderLensLines(lens, now, null).join('\n')];
    const claim = workNext(seat, deps);
    ctx.recorder.event('op-held-world', { cards, owner: cell.owner, writer, claim });
    if (claim.code !== 0 || claim.cell.id !== cell.id || claim.lentTo !== 'OP' || writer !== seat) {
      return { ok: false, diff: JSON.stringify(claim), reason: 'op-cell-not-lent' };
    }
    if (cards.some((card) => !card.includes('OP owns 1 open cell(s)') ||
      !card.includes('Eligible hands can claim work with eln work next') || /⚠ OP holds|hands cannot pull|OP should hold 0/iu.test(card))) {
      return { ok: false, diff: cards.join('\n'), reason: 'misleading-op-ownership' };
    }
    return { ok: true };
  },
}];
