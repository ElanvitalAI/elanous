// CELL-PR-LINK-READ-BY-ASSIGN-REST-SHARED-LOOKUP: one shared PR-to-cell lookup on every door.
// assignment · work who · work next all ask prCellIds (branch tokens · title head · (CELL) · body 칸: · the pr cell field)
// — a PR that names its cell only in the branch or only in the body is still that cell's PR on every door —
// and the fleet conductor's in-flight goal pr joins the who door's evidence PRs.
import { conductorGoalPrsInFlight, openPrCellMap, prCellIds } from '../../../kit/cell-busy/index.js';
import { prNamesCell } from '../../../steward/space/cell-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-PR-LINK-REST-SHARED-LOOKUP',
  title: 'Every door answers with the same open-PR lookup (branch · body · fleet goal.pr)',
  async run(ctx) {
    const branchOnly = { number: 53149, branch: 'HAND-03/cell-pr-link-rest', title: '[TC] tidy the reader', body: null, state: 'OPEN' };
    const bodyOnly = { number: 53150, branch: 'HAND-03/tidy', title: '[TC] tidy the reader', body: '칸: CELL-PR-LINK-REST', state: 'OPEN' };
    const capsule = { number: 53151, branch: 'capsule/60f2425f-7691-4c47-990d-9319cfc3d3e5', title: 'x', body: null, state: 'OPEN' };
    // work next (openPrCellMap) and the who/assignment matcher (prCellIds) must agree on all three doors:
    const openByCell = openPrCellMap([branchOnly, bodyOnly, capsule]);
    const sharedIds = new Set<string>();
    for (const pr of [branchOnly, bodyOnly, capsule]) for (const id of prCellIds(pr)) sharedIds.add(id);
    // the old title/branch-only matcher the who door used to run — the false «none» this cell removes:
    const oldMissesBodyOnly = !prNamesCell(bodyOnly, 'CELL-PR-LINK-REST');
    // the fleet conductor's in-flight goal pr (the ledger row's pr field) — the shared fleet goal.pr source:
    const fleetPrs = conductorGoalPrsInFlight({
      goals: {
        'G-1': { id: 'CELL-PR-LINK-REST', version: 'V1', status: 'placed', host: 'h1', pr: 53148 },
        'G-2': { id: 'CELL-B', version: 'V1', status: 'done', pr: 1 },
        'G-3': { id: 'CELL-C', version: 'V1', status: 'placed' },
      },
    }, 'V1');
    const result = {
      branchOnly: openByCell.get('CELL-PR-LINK-REST') ?? [], sharedIds: [...sharedIds],
      capsuleIds: [...prCellIds(capsule)], fleetPrs: fleetPrs.get('CELL-PR-LINK-REST') ?? [], oldMissesBodyOnly,
    };
    ctx.recorder.event('shared-lookup', result);
    const ok = JSON.stringify((openByCell.get('CELL-PR-LINK-REST') ?? []).slice().sort()) === '[53149,53150]'
      && sharedIds.has('CELL-PR-LINK-REST') && sharedIds.has('CELL-B') === false
      && result.capsuleIds.length === 0 && JSON.stringify(result.fleetPrs) === '[53148]';
    return ok ? { ok: true } : { ok: false, diff: `shared lookup disagreement: ${JSON.stringify(result)}` };
  },
}];
