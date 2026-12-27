import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIAGE-CHECKS-FOLLOW-FREE-ROOM', title: 'Checks follow free room independently of repairs',
  async run(ctx) {
    const now = new Date('2026-12-20T00:00:00Z');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const head = (n: number) => n.toString(16).padStart(40, 'a');
    for (const [room, timedOut, running, queued = 0, more = {}] of [[null, false, false, 0, { ceiling: 0 }], [null, false, false, 0, { ceiling: 1 }], [5, false, false, 0, { ceiling: 0 }], [9, false, false, 0, { stale: true }], [5, false, false, 105], [5, false, false, 2], [0, false, false], [2, false, false], [20, false, false], [25, false, false], [null, false, false], [2, true, false], [null, false, true], [2, false, true]] as readonly (readonly [number | null, boolean, boolean, number?, { ceiling?: number; stale?: boolean }?])[]) {
      const root = join(ctx.universeRoot, `${room}-${timedOut}-${running}-${queued}-${more.ceiling}-${more.stale}`);
      const read = more.stale ? null : room, ceiling = more.ceiling ?? 20;
      const home = join(root, 'land-graph');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(root, 'gate-desk'), { recursive: true });
      if (room !== null) writeFileSync(join(root, 'gate-desk', 'last-scale.json'), JSON.stringify({ at: new Date(now.getTime() - (more.stale ? 86_400_000 : 0)).toISOString(), lanes: [{ lane: 'pregate', jobKind: 'pr-repair', room, queued: 0 }, { lane: 'pregate', room, queued }] }));
      if (more.ceiling !== undefined) {
        const set = await setOpsValue({ key: 'pr-aging.yaml#triage.check_ceiling', value: more.ceiling, by: 'OP', why: 'scene: the ceiling is lowered',
        untilMs: Date.now() + 3_600_000 }, { stateRoot: root }); // the reader of operating values goes by the real clock
        assert(set.ok, set.error);
      }
      if (running) {
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        writeFileSync(join(root, 'land-graph', 'pr-triage.json'), JSON.stringify({ version: 1, jobs: { [`30@${head(30)}`]: { pr: 30, head: head(30), pid: 123, at: now.toISOString(), log: 'check.log' } } }));
      }
      const prs: PrInfo[] = Array.from({ length: 40 }, (_, i) => {
        const number = i + 1;
        return { number, head: head(number), base: 'main', draft: false, state: 'OPEN', title: `Change ${number}`,
          files: [number === 36 ? 'src/oauth/x.ts' : `src/change-${number}.ts`],
          headRef: fleet.agentBranchPrefixes[0] + 'change-' + number, author: fleet.agentAuthors[0]!,
          body: number === 38 ? '[hold] owner decision pending' : '', crossRepo: number === 39 };
      });
      const times = new Map(prs.map(p => [p.head, now.getTime() - (40 - p.number) * 60_000]));
      writeFileSync(join(home, 'ledger.jsonl'), [31, 32, 33, 34, 35].map(pr => JSON.stringify({
        pr, head: head(pr), cls: 'ratchet-preflight', mode: 'live', at: now.toISOString(), event: 'refused', why: 'fixture',
      })).join('\n') + '\n');
      const repairs: number[] = [];
      const result = await triageRunOnce({ stateRoot: root, listPrs: async () => prs, headTimes: () => times },
        livePrTriagePolicy()!, now, { enabled: true, force: true, started: Date.now() - (timedOut ? 86_400_000 : 0) }, () => ({
          ready: () => assert.fail('Unexpected ready'), close: () => assert.fail('Unexpected close'),
          alive: (pid: number) => running && pid === 123, incidents: () => ({ opened: [], open: 0 }),
        }), { board: [{ id: 'ACTIVE-WRITER', title: 'Another writer', updatedBy: 'TC', status: 'yellow', updatedAt: now.toISOString(), writer: { seat: 'TC', by: 'TC', at: now.toISOString() } }], queue: join(home, 'queue'), facts: new Map(), decide: async () => assert.fail('Unexpected overlap'),
          jobPorts: { repairHosts: () => [], door(argv) {
            if (argv[1] === 'repair') { const pr = Number(argv[3]); repairs.push(pr); return { ok: true, stdout: JSON.stringify({ pr, head: head(pr), result: 'repaired' }) }; }
            return { ok: true, stdout: '{}' };
          } },
        }, { seatRoot: root, cellOf: p => p.number === 40 ? { id: 'ACTIVE-WRITER', status: 'yellow' } : null, reviewFail: p => p.number === 37 });
      const checks = result.r.ledger.filter(r => r.cls === 'pregate' && r.state === 'launched');
      ctx.recorder.event('triage.room', { room, checks: checks.length, repairs, ledger: result.r.ledger });
      if (timedOut) {
        assert.equal(checks.length, 0);
        assert.equal(repairs.length, 0);
        const timeRows = result.r.ledger.filter(r => r.state === 'deferred' && /No time left \(0\)/.test(r.why));
        assert(timeRows.some(r => r.cls === 'pregate'), 'missing check time deferral');
        assert(timeRows.some(r => r.cls === 'repair'), 'missing repair time deferral');
        continue;
      }
      const policy = livePrTriagePolicy()!;
      const unmeasured = ceiling > 0 ? Math.min(ceiling, Math.max(1, Math.floor(ceiling * policy.unmeasuredCeilingShare))) : 0;
      assert.equal(checks.length, read === null ? unmeasured - Number(running) : Math.min(Math.max(0, read - queued), ceiling), `room ${room} queued ${queued} running ${running}, checks ${checks.length}`);
      assert.equal(repairs.length, 3);
      assert.deepEqual(checks.map(r => r.pr), Array.from({ length: checks.length }, (_, i) => 30 - Number(running) - i).sort((a, b) => a - b));
      if (running) assert.equal(result.r.ledger.find(r => r.pr === 30)?.state, 'running');
      const deferred = result.r.ledger.filter(r => r.cls === 'pregate' && r.state === 'deferred');
      assert(deferred.every(r => read === null ? /No check room \(\d+; room not measured\)/.test(r.why) : /No check room \(\d+\)/.test(r.why)));
      for (const pr of [36, 37, 38, 39, 40]) {
        const protectedRow = result.r.ledger.find(r => r.pr === pr);
        assert(protectedRow, `missing protected PR ${pr}`);
        assert(!['launched', 'closed'].includes(protectedRow.state), `protected PR ${pr} acted`);
        assert.notEqual(protectedRow.cls, 'pregate', `protected PR ${pr} queued for checks`);
      }
    }
    return { ok: true };
  },
}];
