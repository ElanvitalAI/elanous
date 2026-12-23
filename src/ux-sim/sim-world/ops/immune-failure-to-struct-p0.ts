import { failures, recordFailure, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-FAILURE-TO-STRUCT-P0',
  title: 'Repeated failures raise one structural P0 cell',
  async run(ctx) {
    const root = ctx.universeRoot;
    const board = new Map<string, ChecklistAddInput>();
    const register = (_version: string, cell: ChecklistAddInput) => { board.set(cell.id, cell); };
    const count = opsNumber('failure-inbox.yaml#repeat_structural_min', root);
    let id = '';
    for (let i = 0; i < count; i++) id = recordFailure('Synthetic repeated failure', { kind: 'test', ref: 'sim-target' }, root, i + 1);
    const first = promoteRepeatFailures(root, 100, register);
    recordFailure('Synthetic repeated failure', { kind: 'test', ref: 'sim-target' }, root, 101);
    const second = promoteRepeatFailures(root, 102, register);
    const row = failures(root).find(r => r.id === id);
    const cell = [...board.values()][0];
    const actual = { rows: failures(root).length, cells: board.size, first: first.length, second: second.length,
      priority: cell?.priority, verdict: row?.verdict, linked: row?.structCell === cell?.id };
    ctx.recorder.event('repeat-to-struct', actual);
    return actual.rows === 1 && actual.cells === 1 && actual.first === 1 && actual.second === 0 &&
      actual.priority === 'P0' && actual.verdict === 'STRUCTURAL' && actual.linked === true
      ? { ok: true } : simWorldFailure('repeat-to-struct mismatch', JSON.stringify(actual));
  },
}];
