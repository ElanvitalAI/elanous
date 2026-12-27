import { readGraphFile } from '../../../graph-v2/graph-document.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runChaosKit } from '../../../kit/chaos-drill/node.js';
import { dailyDrillPath } from '../../../kit/chaos-drill/daily.js';
import { drillLedgerPath, readDrillLedger } from '../../../kit/chaos-drill/executor.js';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-LADDER-L1-L5-DRILL-DAILY-PROOF',
  title: 'Daily trigger retains five immune drill levels through the shared chaos entry',
  async run(ctx) {
    const graph = readGraphFile(resolve(import.meta.dir, '../../../../graphs/triggers/immune-ladder-daily.yaml'));
    assert.equal(graph.loop.trigger.cron.split(' ').slice(2).join(' '), '* * *');
    const node = graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node);
    assert.equal(node.kind, 'kit:chaos-drill');
    const output = await runChaosKit(node.input.action, node.input, ctx.universeRoot);
    const report = JSON.parse(readFileSync(dailyDrillPath(ctx.universeRoot), 'utf8'));
    assert.deepEqual(report.rows.map((r: { level: string }) => r.level), ['L1', 'L2', 'L3', 'L4', 'L5']);
    const ledger = readDrillLedger(drillLedgerPath(ctx.universeRoot, loadChaosCatalog()));
    for (const row of report.rows) {
      assert.equal(row.error, null);
      assert.ok(row.result, `${row.level}: injector must run`);
      assert.ok(row.owners.length > 0);
      const events = ledger.filter(e => e.drill === row.result.drill);
      assert.equal(events.filter(e => e.phase === 'inject').length, 2);
      assert.equal(events.filter(e => e.phase === 'rollback').length, 2);
      assert.equal(events.filter(e => e.phase === 'verdict').length, 1);
      assert.ok(row.result.reinject);
      if (row.result.verdict === 'FAIL') assert.ok(row.result.gap);
    }
    assert.equal(output.ok, report.rows.every((r: { result: { verdict: string } }) => r.result.verdict === 'PASS'));
    assert.equal(output.outcome, output.ok ? 'ok' : 'fail');
    ctx.recorder.event('immune.daily-ladder', { levels: report.rows.map((r: { level: string }) => r.level), pass: report.pass });
    // Process lifecycle cases are n/a: the ladder schedules existing injectors; it adds no process launcher or reaper.
    return { ok: true };
  },
}];
