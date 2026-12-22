// L2: synthetic worker receipts enter the production within-cell coordinator.
import assert from 'node:assert/strict';
import { type CellSlice, type CellFanoutResult } from '../../../worker/subagent-cell-fanout.js';
import { createSubagentCellFanoutProvider } from '../../../graph-runner/capability-providers/subagent-cell-fanout.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-SUBAGENT-FANOUT-WITHIN-CELL-PROOF';
const files = ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'];
const cases = [
  { id, edge: 'happy', title: 'L2: four simultaneous children deliver one verified six-file patch' },
  { id: 'SUBAGENT-FANOUT-OVERLAP', edge: 'overlap', title: 'L2: overlapping edits trigger re-slicing before merge' },
  { id: 'SUBAGENT-FANOUT-STALE', edge: 'stale', title: 'L2: concurrent head change refuses stale child patches' },
];
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(({ id, edge, title }) => ({
  id, title, async run(ctx) {
    let plans = 0, active = 0, peak = 0, snapshots = 0, merges = 0, verifies = 0;
    const seen: string[] = [];
    try {
      const provider = createSubagentCellFanoutProvider(() => ({
        snapshot: async () => edge === 'stale' && ++snapshots > 1 ? 'new-head' : 'shared-head',
        density: () => 4,
        plan: async ({ snapshot, k, conflicts }) => {
          assert.equal(snapshot, 'shared-head'); assert.equal(k, 4);
          if (++plans > 1) assert.ok(conflicts.includes('a.ts'));
          const groups = [['a.ts', 'b.ts'], ['c.ts', 'd.ts'], ['e.ts'], ['f.ts']];
          return groups.map((group, n): CellSlice => ({ id: `part-${n}`, kind: 'make', files: group, level: 0 }));
        },
        run: async (slice, { snapshot, level }) => {
          assert.equal(snapshot, 'shared-head'); assert.equal(level, 0);
          active++; peak = Math.max(peak, active); seen.push(snapshot);
          await new Promise(resolve => setTimeout(resolve, 1)); active--;
          const output = [...slice.files];
          return { id: slice.id, snapshot, files: output, ok: true, patch: output.map(file => `+${file}`).join('\n') };
        },
        merge: async (patches, snapshot) => {
          merges++; assert.equal(snapshot, 'shared-head');
          if (edge === 'overlap' && merges === 1) return { ok: false, conflicts: ['a.ts'] };
          assert.deepEqual(patches.flatMap(p => p.files).sort(), [...files].sort());
          return { ok: true, patch: patches.map(p => p.patch).join('\n') };
        },
        verify: async (patch, snapshot) => {
          verifies++; assert.equal(snapshot, 'shared-head');
          assert.deepEqual(patch.split('\n').sort(), files.map(file => `+${file}`).sort()); return true;
        },
      }));
      const reply = await provider({ graphId: id, runId: edge, nodeId: id, outputs: {},
        input: {}, nodeInput: { goal: 'Update six files', files } });
      const result = reply.result as unknown as CellFanoutResult;
      assert.ok(result);
      assert.equal(peak, 4); assert.ok(seen.every(snapshot => snapshot === 'shared-head'));
      if (edge === 'stale') {
        assert.equal(result.status, 'blocked'); assert.equal(result.patch, undefined);
        assert.equal(merges, 0); assert.equal(verifies, 0);
      } else {
        assert.equal(result.status, 'green'); assert.equal(merges, edge === 'overlap' ? 2 : 1); assert.equal(verifies, 1);
        assert.equal(plans, edge === 'overlap' ? 2 : 1);
        assert.equal(result.patch?.split('\n').length, 6);
      }
      ctx.recorder.event('cell-fanout', { edge, peak, plans, merges, verifies, ...result });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Within-cell fanout invariant failed'); }
  },
}));
