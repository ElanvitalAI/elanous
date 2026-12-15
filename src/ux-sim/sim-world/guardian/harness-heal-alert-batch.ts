import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-HEAL-ALERT-BATCH',
  title: 'Heal-loop sends one alert per cause in a 30-minute window',
  engines: ['graph'],
  async run(ctx) {
    const root = ctx.universeRoot;
    const graph = join(root, 'heal-loop.yaml');
    const fixture = `graph_id: heal-loop
version: 1
entry_node: diagnose
terminal_nodes: [failed]
nodes:
  - { node_id: diagnose, kind: agent, recipe: 'cmd:diagnose', max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: diagnose, to: failed }
`;
    const controlGraph = join(root, 'unrelated-loop.yaml');
    writeFileSync(graph, fixture);
    writeFileSync(controlGraph, fixture.replace('graph_id: heal-loop', 'graph_id: unrelated-loop'));
    writeFileSync(join(root, 'recipes.yaml'), 'diagnose:\n  command: "synthetic diagnosis"\n');
    const RealDate = Date;
    const start = RealDate.parse('2026-12-12T23:45:00Z') + ctx.seed;
    let now = start;
    const alerts: string[] = [];
    const statuses: string[] = [];
    const inputs = [
      [0, 'probe unavailable'],
      [1 * 60_000, 'probe unavailable'],
      [2 * 60_000, 'credentials expired'],
      [15 * 60_000, 'probe unavailable'],
      [31 * 60_000 - 1, 'probe unavailable'],
      [31 * 60_000, 'sensor offline'],
      [31 * 60_000, 'probe unavailable'],
      [32 * 60_000, 'probe unavailable'],
    ] as const;
    try {
      globalThis.Date = class extends RealDate {
        constructor(value: string | number = now) { super(value); }
        static override now() { return now; }
      } as DateConstructor;
      for (const [index, [offset, cause]] of inputs.entries()) {
        now = start + offset;
        const result = await runGraph(index === inputs.length - 1 ? controlGraph : graph, {
          runId: `heal-synthetic-${index}`,
          deps: {
            root,
            runBash: async () => ({ stdout: JSON.stringify({ outcome: 'fail', why: cause }), stderr: '', exitCode: 0 }),
            postOpAlert: (body) => {
              alerts.push(body.split(' · ')[1]!);
              if (index === 0) now += 60_000;
            },
          },
        });
        statuses.push(result.status);
      }
    } finally {
      globalThis.Date = RealDate;
    }
    const ledger = JSON.parse(readFileSync(join(root, 'heal/alert-batch.json'), 'utf8'));
    const expired = ledger.expiredRepeats?.map((item: { alertKey: string; suppressedCount: number; refs: string[] }) => ({
      cause: item.alertKey, repeats: item.suppressedCount, refs: item.refs.map(ref => basename(ref)),
    }));
    ctx.recorder.event('heal-alert-batch', { alerts, statuses, expired });
    const expected = ['heal-synthetic-0', 'heal-synthetic-2', 'heal-synthetic-5', 'heal-synthetic-6'];
    const expectedExpired = [{
      cause: 'diagnose: probe unavailable', repeats: 3,
      refs: ['heal-synthetic-0.json', 'heal-synthetic-1.json', 'heal-synthetic-3.json', 'heal-synthetic-4.json'],
    }];
    return alerts.join() === expected.join() && statuses.every(status => status === 'failed')
      && JSON.stringify(expired) === JSON.stringify(expectedExpired)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ expected, alerts, statuses, expectedExpired, expired }) };
  },
}];
