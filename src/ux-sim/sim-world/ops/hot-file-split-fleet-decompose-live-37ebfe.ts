import { deepStrictEqual, ok } from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetDecomposePolicy } from '../../../worker/fleet-decompose.js';
import { appendOutcomeRows, liveFleetDecomposePorts, readOutcomeRows, waitHostClaim } from '../../../worker/fleet-decompose-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-FLEET-DECOMPOSE-LIVE-37EBFE',
  title: 'Fleet decomposition preserves outcome and retry ledger behavior',
  async run(ctx) {
    const repo = ctx.universeRoot;
    const outcomesLedger = join(repo, 'batch', 'outcomes.jsonl');
    const base = loadFleetDecomposePolicy();
    const policy = { ...base, outcomesLedger, failureStates: ['interim'], fanOut: { ...base.fanOut, infraRetryHourlyCap: 2 } };
    const ports = await liveFleetDecomposePorts({ repo, policy, eln: [] });
    deepStrictEqual(readOutcomeRows(policy), []);
    const at = '2026-12-01T00:00:00.000Z';
    appendOutcomeRows(policy, [
      { cell: 'A', state: 'done', summary: 'progress\nCHILD_RESULT A pr=17 head=x', parent: 'P' },
      { cell: 'B', state: 'done', summary: 'CHILD_RESULT A pr=17 head=x' },
    ], new Date(at));
    appendFileSync(outcomesLedger, 'broken row\n');
    ports.onInfraRetry?.('B', 'busy');
    ports.onInfraRetry?.('B', 'offline');
    const retries = readFileSync(outcomesLedger, 'utf8').trim().split('\n').slice(-2).map(line => {
      const { event, cell, cause, retriesPerHour, tripped } = JSON.parse(line);
      return [event, cell, cause, retriesPerHour, tripped];
    });
    const rows = readOutcomeRows(policy);
    ctx.recorder.event('ledger', { rows, retries });
    deepStrictEqual(rows, [
      { cell: 'A', state: 'done', pr: 17, summary: 'CHILD_RESULT A pr=17 head=x', parent: 'P', at },
      { cell: 'B', state: 'interim', summary: 'CHILD_RESULT A pr=17 head=x', at },
    ]);
    deepStrictEqual([ports.pastFailures('A'), ports.pastFailures('b')], [0, 1]);
    deepStrictEqual(retries, [['infra-retry', 'B', 'busy', 1, false], ['infra-retry', 'B', 'offline', 2, true]]);

    const trace: string[] = [];
    let now = 0;
    const claim = await waitHostClaim(10, undefined, 1, kind => {
      trace.push(kind);
      now = 11;
      return { granted: true, why: 'late', release: () => trace.push('release') };
    }, () => now);
    ctx.recorder.event('late-claim', { trace, why: claim.why });
    deepStrictEqual(trace, ['decompose-sub', 'release']);
    deepStrictEqual(claim, { granted: false, why: 'host slot granted past the wait — given back' });

    const worker = join(import.meta.dir, '../../../worker');
    const source = (name: string) => readFileSync(join(worker, name + '.ts'), 'utf8');
    const live = source('fleet-decompose-live');
    ok(live.split('\n').length - 1 < 227); // wc -l at 386fbc7a4c5a
    for (const name of ['fleet-decompose-ledger', 'fleet-decompose-host-claim']) {
      ok(live.includes(`from './${name}.js'`));
      ok(!source(name).includes('fleet-decompose-live'));
    }
    return { ok: true };
  },
}];
