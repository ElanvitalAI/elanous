import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

// 12-24: #49857 failed 14 times on one head — two files whose names differ only by case, which a Mac cannot check out. Every run merged it again.
const TWIN = 'merge failed: error: Your local changes to the following files would be overwritten by merge: expect/OFFICE-KPI-FED.json';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-STOPS-SAME-FAILURE', title: 'The same failure twice on one head waits for a new head',
  async run(ctx) {
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const root = join(ctx.universeRoot, 'triage'), home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const why = new Map<number, string>(), heads = new Map<number, string>();
    const [stuck, moment, changing] = [1, 2, 3];
    const newHead = (pr: number, n: number) => heads.set(pr, `${pr}${n}`.padStart(40, 'a'));
    for (const pr of [stuck, moment, changing]) newHead(pr, 1);
    let turn = 0, build = 'b1';
    const round = async () => {
      const now = new Date(Date.parse('2026-12-24T00:00:00Z') + 30 * 60_000 * turn++);
      const prs: PrInfo[] = [...heads].map(([number, head]) => ({ number, head, base: 'main', draft: false, state: 'OPEN', title: `Change ${number}`,
        files: [`src/change-${number}.ts`], headRef: `${fleet.agentBranchPrefixes[0]}change-${number}`, author: fleet.agentAuthors[0]!, body: '', crossRepo: false }));
      writeFileSync(join(home, 'ledger.jsonl'), prs.map(p => `${JSON.stringify({ pr: p.number, head: p.head, cls: 'ratchet-preflight', mode: 'live', at: now.toISOString(), event: 'refused', why: 'fixture' })}\n`).join(''));
      const tried: number[] = [];
      const { r } = await triageRunOnce({ stateRoot: root, listPrs: async () => prs, headTimes: () => new Map(prs.map(p => [p.head, now.getTime() - 3_600_000])) },
        livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now(), build }, () => ({
          ready: () => assert.fail('Unexpected ready'), close: () => assert.fail('Unexpected close'), alive: () => false, incidents: () => ({ opened: [], open: 0 }),
        }), { board: [], queue: join(home, 'queue'), facts: new Map(), decide: async () => assert.fail('Unexpected overlap'),
          jobPorts: { repairHosts: () => [], door(argv) {
            if (argv[1] !== 'repair') return { ok: true, stdout: '{}' };
            const pr = Number(argv[3]); tried.push(pr);
            return { ok: true, stdout: JSON.stringify({ pr, head: heads.get(pr), result: 'refused', why: why.get(pr) }) };
          } },
        }, { seatRoot: root, cellOf: () => null, reviewFail: () => false });
      ctx.recorder.event('triage.round', { tried, ledger: r.ledger });
      return { tried: tried.sort(), of: (pr: number) => r.ledger.find(x => x.pr === pr)! };
    };
    why.set(stuck, TWIN); why.set(moment, 'fetch failed: connect ETIMEDOUT'); why.set(changing, 'merge failed: conflict in a.ts');
    assert.deepEqual((await round()).tried, [1, 2, 3]);
    why.set(changing, 'the check found a type error'); // another cause starts the count over
    assert.deepEqual((await round()).tried, [1, 2, 3]);
    const third = await round();
    assert.deepEqual(third.tried, [2, 3], 'the head that failed twice alike waits');
    assert.equal(third.of(stuck).state, 'kept');
    assert.match(third.of(stuck).why, /Failed 2 times alike on this head; waits for a new head, another build or 2026-12-24T06:30:00.000Z: .*overwritten by merge/);
    assert.deepEqual((await round()).tried, [2], 'the second cause has now also failed twice; the network failure never counts');
    // The cause was our own tool: another build runs, and each waiting head gets one try.
    build = 'b2'; why.set(moment, 'merge failed: write a.ts: No space left on device');
    assert.deepEqual((await round()).tried, [1, 2, 3], 'another build tries again');
    assert.deepEqual((await round()).tried, [2], 'it failed the same way again, so it waits again; a full disk never counts');
    // Nothing changed, but six hours went by since that try (12 rounds of 30 minutes).
    for (let i = 0; i < 10; i++) assert.deepEqual((await round()).tried, [2]);
    assert.deepEqual((await round()).tried, [1, 2, 3], 'one more try after six hours');
    assert.deepEqual((await round()).tried, [2], 'and the wait begins again');
    newHead(stuck, 2);
    assert.deepEqual((await round()).tried, [1, 2], 'a new head is tried again');
    writeFileSync(join(home, 'pr-triage-failures.json'), '{broken');
    assert.deepEqual((await round()).tried, [1, 2, 3], 'a broken book stops nothing');
    return { ok: true };
  },
}];
