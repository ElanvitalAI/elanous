import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import type { SimWorldScenario } from '../types.js';

const id = 'CLEAR-TYPECHECK-1B79A7A3C358';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLEAR-TYPECHECK-1B79A7A3C358-PROOF',
  title: 'Boundary callbacks compile and a failed capsule retries through PR harvest',
  async run(ctx) {
    const check = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit',
      '--strict', '--skipLibCheck', '--types', 'bun-types', '--module', 'esnext',
      '--moduleResolution', 'bundler', '--target', 'es2022', 'test/forbid-external-effects.ts',
      'src/domains/finviz-image.test.ts', 'src/ux-sim/fake-cloud-billing-world.test.ts',
      'src/ux-sim/warm-hq-move-follow-sim.test.ts'], { cwd: repo, encoding: 'utf8' });
    if (check.status !== 0) {
      const failure = `whole result: expected typecheck exit 0, observed ${JSON.stringify({ status: check.status, detail: check.stdout || check.stderr || String(check.error) })}`;
      return { ok: false, reason: failure, diff: failure };
    }

    const sub = { id, title: 'Check boundary callbacks', doneWhen: 'Focused compilation passes',
      files: ['src/control-plane/remote-primary-candidates.ts'], dependsOn: [], sim: 'eln sim new ops/' + id };
    const parent = { id: 'BOUNDARY', goal: sub.title };
    const plan = { subcells: [sub] };
    const envelope = (state: string, summary: string) => JSON.stringify({
      plan: { slots: { slots: 1 } }, envelopes: [{ id, state, summary }],
    });
    let pinned = false;
    const { worker, d } = await splitFixture(ctx.universeRoot, async () => {
      const first = readLedger(d).goals[id]!;
      nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => envelope('failed', 'mission startup failed before receipt') } });
      nodeAutopsy(d);
      nodePlace(d);
      const retry = readLedger(d).goals[id]!;
      // Empty poll and a concurrent placement tick must leave the second capsule alone.
      nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => null } });
      nodePlace(d);
      const current = readLedger(d).goals[id]!;
      pinned = retry.status === 'placed' && !!retry.batch && retry.batch !== first.batch
        && current.batch === retry.batch && current.host === retry.host;
      return envelope('done', 'CHILD_RESULT ' + id + ' pr=50101 head=aaaaaaaaaaaa');
    });
    await worker.register(sub, parent, plan);
    const result = await worker.runSubCell(sub, 1, parent, plan);
    const ledger = readLedger(d);
    const row = ledger.goals[id];
    const observed = { pinned, batches: Object.keys(ledger.batches).length, status: row?.status, pr: row?.pr };
    ctx.recorder.event('typecheck.harvest', observed);
    if (pinned && observed.batches === 2 && row?.status === 'done' && row.pr === 50101 && result.pr === row.pr) return { ok: true };
    const expected = { pinned: true, batches: 2, status: 'done', pr: 50101, resultPr: 50101 };
    const actual = { ...observed, resultPr: result.pr };
    const failure = `whole result: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`;
    return { ok: false, reason: failure, diff: failure };
  },
}];
