import assert from 'node:assert/strict';
import { appendRepairRow } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { repairReadyKpi } from '../../../kit/immune/repair-ready.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-REPAIR-TO-READY-RATIO',
  title: 'Repair to ready KPI row',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-22T12:00:00Z');
    assert.equal(repairReadyKpi(root, now).line, 'repair_to_ready_ratio · unmeasured');
    const at = '2026-12-22T11:59:59Z';
    for (const pr of [1, 1, 2, 3]) {
      appendRepairRow(root, { at, pr, head: 'old', newHead: 'new', result: 'repaired', why: 'fixture', synthetic: false });
    }
    assert.equal(repairReadyKpi(root, now).repair_to_ready_ratio, null);
    appendLedger(root, { at: '2026-12-22T12:00:00Z', mode: 'live', pr: 1, head: 'new', event: 'decision', action: 'wait', why: 'slots 2 full' });
    appendLedger(root, { at: '2026-12-22T12:00:00Z', mode: 'live', pr: 2, head: 'new', event: 'landed' });
    assert.equal(repairReadyKpi(root, now).repair_to_ready_ratio, 2 / 3);
    const previous = process.env.ELANOUS_STATE_DIR;
    const log = console.log;
    let output = '';
    try {
      process.env.ELANOUS_STATE_DIR = root;
      console.log = (...args: unknown[]) => { output += args.join(' '); };
      assert.equal(await runFedKpiCli({ window: '2h' }, { now: () => new Date(now), observeIdle: async () => null }), 0);
    } finally {
      console.log = log;
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
    assert.match(output, /repair_to_ready_ratio · 0\.667 · 2\/3 repaired heads ready/);
    return { ok: true };
  },
}];
