import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, prAgingPolicyPath } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy } from '../../../kit/pr-aging/fleet-triage.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { readUnreadCount } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-ELASTIC-PR-CLEANUP-PROOF',
  title: 'Fleet PR cleanup closes the landed ID git proves, keeps a scene-name-only PR, hands off stale RED and repairs only the dirty head',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = new Date('2026-12-21T12:00:00Z');
    const old = new Date('2026-12-20T00:00:00Z');
    const fleet = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const head = (n: number) => String(n).padStart(40, 'a');
    const prs: PrInfo[] = [1, 2, 3, 4, 5].map(number => ({
      number, head: head(number), base: 'main', draft: false, state: 'OPEN',
      title: number === 1 ? 'Proof (SCENE-AUTHOR-ABC)' : 'Change ' + number,
      files: ['src/change-' + number + '.ts'], headRef: fleet.agentBranchPrefixes[0] + 'change-' + number,
      author: fleet.agentAuthors[0]!, updatedAt: old.toISOString(), labels: [],
    }));
    const dir = join(pregateLaneDir('PREGATE-RED', root), '3-' + head(3).slice(0, 12) + '-fixture');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'receipt.json');
    writeFileSync(file, JSON.stringify({ pr: 3, head: head(3), status: 'RED', steps: [{ name: 'tsc', exit: 1 }] }));
    utimesSync(file, old, old);
    const closed: [number, string][] = [], calls: string[][] = [];
    const deps = { stateRoot: root, now: () => now, listPrs: async () => prs,
      headTimes: () => new Map(prs.map(p => [p.head, old.getTime()])) };
    const src = { seatRoot: root, cellOf: () => null, reviewFail: () => false };
    const policy = livePrTriagePolicy()!;
    assert.equal((await triageCountOnce(deps, policy, src)).outcome, 'due');
    const { r } = await triageRunOnce(deps, policy, now, { enabled: true, force: false, started: Date.now() }, () => ({
        ready: () => assert.fail('Unexpected ready'), alive: () => false, incidents: () => ({ opened: [], open: 0 }),
        close(n, why) { closed.push([n, why]); return { ok: true }; },
      }), { board: [], queue: join(root, 'queue'), decide: async () => assert.fail('Unexpected overlap'),
        route(command) {
          assert(command.includes('1:SCENE-AUTHOR-ABC'));
          return { status: 'ok', exitCode: 0, host: ctx.universeRoot, stdout: prs.map(({ number: n }) =>
            ['F', n, head(n), head(0), 1, '-', Number(n === 1), 0, Number(n === 4),
              n === 1 ? 'cell SCENE-AUTHOR-ABC' : n === 2 ? 'scene fleet/ALREADY-REGISTERED' : ''].join('\t')).join('\n') };
        },
        jobPorts: { door(argv) {
          calls.push([...argv]);
          return { ok: true, stdout: JSON.stringify({ pr: 4, head: head(4), result: 'repaired' }) };
        } },
      }, src);
    assert.equal((await triageCountOnce(deps, policy, src)).outcome, 'idle');
    ctx.recorder.event('cleanup', { ledger: r.ledger, closed, calls });
    // TRIAGE-CLOSE-NEEDS-GIT-PROOF: PR 2 only names a scene main already registers — no git proof, so it stays open
    assert.deepEqual(closed.map(([n]) => n), [1]);
    assert.match(closed[0]![1], /Already on main: cell SCENE-AUTHOR-ABC/);
    assert(closed.every(([, why]) => !/[\r\n]/.test(why)));
    assert.equal(readUnreadCount('RECOVERY', join(root, 'msg/messages.db')), 1);
    assert.deepEqual(calls.map(c => c.slice(0, 6)), [['land', 'repair', 'one', '4', '--head', head(4)]]);
    const rows = r.ledger.map(l => [l.cls, l.state]);
    assert.deepEqual(rows[0], ['dup-close', 'closed']);
    assert(!['dup-close', 'close'].includes(String(rows[1]![0])), 'PR 2 must not be closed: ' + JSON.stringify(rows[1]));
    assert.deepEqual(rows.slice(2), [['recovery', 'launched'], ['repair', 'launched'], ['keep', 'kept']]);
    return { ok: true };
  },
}];
