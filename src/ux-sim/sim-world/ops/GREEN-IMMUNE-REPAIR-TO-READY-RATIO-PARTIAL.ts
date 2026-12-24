import assert from 'node:assert/strict';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-IMMUNE-REPAIR-TO-READY-RATIO-PARTIAL',
  title: 'Four repaired heads, two ready, through the KPI command',
  async run({ universeRoot: root }) {
    const now = new Date('2026-12-22T12:00:00Z');
    for (const pr of [1, 2, 3, 4]) appendRepairRow(root, { at: '2026-12-22T11:59:59Z', pr, head: 'old', newHead: 'new', result: 'repaired', why: 'fixture', synthetic: false });
    for (const pr of [1, 2]) appendLedger(root, { at: now.toISOString(), mode: 'live', pr, head: 'new', event: 'landed' });
    const previous = process.env.ELANOUS_STATE_DIR;
    let output = '';
    try {
      process.env.ELANOUS_STATE_DIR = root;
      const code = await runFedKpiCli({ json: true }, { now: () => now, observeIdle: async () => null, print: text => { output = text; } });
      assert.equal(code, 0, 'KPI command succeeds');
      assert.equal(JSON.parse(output).repair_to_ready_ratio, 0.5, 'U1.3 four repairs, two ready: KPI ratio');
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
    return { ok: true };
  },
}];
