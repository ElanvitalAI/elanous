import { failures, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'COREFIX-50192', title: 'One failed board write cannot starve the next repeated failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    const hit = (line: string, n: number) => { let id = ''; for (let i = 0; i < n; i++) id = recordFailure(line, { kind: 'test', ref: line }, root, 100 + i); return id; };
    const bad = hit('board write fails', min), good = hit('other repeated failure', min), below = hit('below threshold failure', min - 1);
    const board = new Map<string, ChecklistAddInput>();
    let first = true;
    const register = (_version: string, cell: ChecklistAddInput) => {
      if (first && cell.id === 'FAIL-STRUCT-' + bad) throw new Error('board down');
      board.set(cell.id, cell);
    };
    // Exhaust the sweep budget after the promotion step; the rest of the inbox is not this scene's subject.
    const sweep = async (now: number) => { let calls = 0; return sweepFailures(root, now, { register, brain: async () => 'P0 long STRUCTURAL', clock: () => calls++ ? 1e9 : 0 }); };
    await sweep(200);
    const initial = failures(root);
    const firstBad = initial.find(r => r.id === bad), firstGood = initial.find(r => r.id === good), firstBelow = initial.find(r => r.id === below);
    const goodCell = board.get('FAIL-STRUCT-' + good);
    const c = goodCell?.priority === 'P0' && firstGood?.structCell === goodCell.id && firstGood.verdict === 'STRUCTURAL' && board.size === 1;
    const e = !firstBad?.structCell && firstBad?.error?.includes('board down') && !firstBelow?.structCell;
    first = false;
    await sweep(201);
    const retried = failures(root).find(r => r.id === bad);
    const badCell = board.get('FAIL-STRUCT-' + bad);
    const u = goodCell?.priority === 'P0' && firstGood?.structCell === goodCell.id && board.size === 2 && badCell?.priority === 'P0' && retried?.structCell === badCell.id && retried.verdict === 'STRUCTURAL';
    const problems: string[] = [];
    if (!c) problems.push(`C1: expected next P0 cell linked, observed ${Boolean(goodCell && firstGood?.structCell === goodCell.id)} priority=${goodCell?.priority ?? 'none'}`);
    if (!e) problems.push(`E1: expected error recorded and both rows unmarked, observed error=${Boolean(firstBad?.error?.includes('board down'))} bad=${Boolean(firstBad?.structCell)} below=${Boolean(firstBelow?.structCell)}`);
    if (!u) problems.push(`U1: expected first sweep next P0 and retry P0 with 2 cells, observed next=${Boolean(goodCell && firstGood?.structCell === goodCell.id)} retry=${badCell?.priority ?? 'none'} linked=${Boolean(retried?.structCell === badCell?.id && badCell)} cells=${board.size}`);
    ctx.recorder.event('repeat-sweep', { c, e, u, cells: board.size });
    return problems.length ? { ok: false, diff: problems.join('\u2028') } : { ok: true };
  },
}];
