// The real file memory retains recent cases across rotations.
import { deepStrictEqual } from 'node:assert';
import { fileAgentMemory, rotateCaseLedger } from '../../../loop-agent/memory.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-ROTATION-RECENT',
  title: 'Recent cases survive ledger rotation',
  async run(ctx) {
    try {
      const memory = fileAgentMemory(ctx.universeRoot, 'case-rotation', 'OP');
      const first = { at: '2027-01-01T00:00:00.000Z', kind: 'tick', subject: 'first', why: 'evidence', decidedBy: 'TEST', supervisedBy: 'OP' };
      const second = { ...first, subject: 'second' };
      const third = { ...first, subject: 'third' };
      memory.appendCase(first);
      memory.appendCase(second);
      // source: graphs/triggers/watchers-check-agent.yaml cases_rotate_mb; use one row's bytes to exercise the threshold.
      rotateCaseLedger(memory.root, Buffer.byteLength(JSON.stringify(first) + '\n'));
      deepStrictEqual(memory.cases(1).map(row => row.subject), ['second'], 'latest archived case');
      memory.appendCase(third);
      deepStrictEqual(memory.cases(2).map(row => row.subject), ['second', 'third'], 'recent cases across files');
      deepStrictEqual(memory.cases(10).map(row => row.subject), ['first', 'second', 'third'], 'all cases in order');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error), 'CASE-ROTATION-RECENT');
    }
  },
}];
