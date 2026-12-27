import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts, parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-REPAIR-MERGE-DOORS-RESTORE',
  title: 'Standing triage retries only the gate, repairs once and protects fresh absorbed heads',
  async run(ctx) {
    const root = ctx.universeRoot, home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const now = new Date('2026-12-20T00:00:00Z');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const head = (n: number) => n.toString(16).padStart(40, 'a');
    const branch = (n: number) => fleet.agentBranchPrefixes[0] + 'change-' + n;
    let prs: PrInfo[] = [1, 2, 3, 4, 5, 6].map(number => ({
      number, head: head(number), base: 'main', draft: false, state: 'OPEN', title: 'Change ' + number,
      files: ['src/change-' + number + '.ts'], headRef: branch(number), author: fleet.agentAuthors[0]!,
      labels: number === 6 ? ['missing-test'] : [], crossRepo: number === 6,
    }));
    const times = new Map(prs.map(p => [p.head, now.getTime() - (p.number === 4 ? 0 : 24 * 3_600_000)]));
    const signals = ['stale-head', 'ratchet-preflight', 'stale-head', 'stale-head', 'merge-conflict'];
    writeFileSync(join(home, 'ledger.jsonl'), signals.map((cls, i) => JSON.stringify({
      pr: i + 1, head: head(i + 1), cls, mode: 'live', at: now.toISOString(), event: 'refused', why: 'fixture',
    })).join('\n') + '\n');
    const facts = parseFleetFacts([3, 4].map(n => ['F', n, head(n), head(0), 1, '-', 0, 1, 0].join('\t')).join('\n'));
    const calls: string[][] = [], closed: number[] = [];
    let retry = false;
    const tick = () => triageRunOnce({ stateRoot: root, listPrs: async () => prs, headTimes: () => times },
      livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now() }, () => ({
        ready: () => assert.fail('Unexpected ready'), alive: () => false, incidents: () => ({ opened: [], open: 0 }),
        close(n, comment) {
          assert.match(comment, /already in main.*changes nothing/);
          closed.push(n);
          return { ok: true };
        },
      }), { board: [], queue: join(home, 'queue'), facts, decide: async () => assert.fail('Unexpected overlap'),
        jobPorts: {
          repairHosts: () => [],
          door(argv) {
            calls.push([...argv]);
            if (argv[1] === 'smart-merge') return { ok: true, stdout: JSON.stringify({ result: 'merged', newHead: head(9) }) };
            if (argv[1] === 'repair') return { ok: true, stdout: JSON.stringify({ pr: 2, head: head(2), result: 'repaired' }) };
            return { ok: retry, why: retry ? undefined : 'Gate unavailable', stdout: JSON.stringify({ key: 'job', kind: 'pregate-light', status: 'queued', params: { pr: '1', head: head(9) } }) };
          },
        },
      }, { seatRoot: root, cellOf: () => null });
    const first = await tick();
    ctx.recorder.event('triage.first', { ledger: first.r.ledger, closed, calls });
    assert.deepEqual(first.r.ledger.map(r => [r.cls, r.state]), [
      ['merge-regate', 'failed'], ['repair', 'launched'], ['absorbed-close', 'closed'],
      ['keep', 'kept'], ['hand-back', 'case'], ['keep', 'kept'],
    ]);
    prs = prs.filter(p => p.number !== 3);
    // The next snapshot has advanced to the pushed SHA. Only the failed post-merge gate may repeat.
    prs = prs.map(p => p.number === 1 ? { ...p, head: head(9) } : p);
    times.set(head(9), now.getTime());
    retry = true;
    assert.equal((await tick()).r.ledger[0]?.state, 'launched');
    assert.equal((await tick()).r.ledger[0]?.state, 'kept');
    assert.deepEqual(closed, [3]);
    assert.equal(calls.length, 4);
    const merge = calls.filter(c => c[1] === 'smart-merge');
    const repairs = calls.filter(c => c[1] === 'repair');
    const gates = calls.filter(c => c[0] === 'job');
    assert.equal(merge.length, 1);
    assert.equal(repairs.length, 1);
    assert.equal(gates.length, 2);
    assert.deepEqual(merge[0]!.slice(2, 7), ['1', '--head', head(1), '--branch', branch(1)]);
    assert.deepEqual(repairs[0]!.slice(2, 8), ['one', '2', '--head', head(2), '--branch', branch(2)]);
    for (const gate of gates) {
      assert(gate.includes('pregate-light') && gate.includes('pr=1') && gate.includes('head=' + head(9)));
    }
    assert.deepEqual(readRepairRows(root).map(r => [r.pr, r.head]), [[2, head(2)]]);
    return { ok: true };
  },
}];
