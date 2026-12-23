import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import { acceptUnion } from '../../../kit/elan-organ/union-accept.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['PROOF', 'RECLAIM', 'VERIFY', 'MISSING', 'ZERO-TIME'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-M5-UNION-COST-RECEIPT-${mode}`, title: `Union cost receipt: ${mode}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string;
    };
    if (mode === 'PROOF') world.hosts = world.hosts.slice(0, 2);
    let head = world.base, serial = 0, prs = 0, lands = 0, checks = 0, attempts = 0, faulted = false, fenced = false, clock = 0, lost = '';
    const deliveries = new Map<string, string>(), heads = new Set([world.base]);
    const calls: string[][] = [], hosts = new Set<string>(), brains: string[] = [];
    const leases = new Set<string>();
    const git = (args: readonly string[]) => {
      calls.push([...args]);
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'change.ts\0';
      if (args[0] === 'merge') { head = args.at(-1)!; heads.add(head); }
      return '';
    };
    const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, {
      code: () => true, source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain, git,
      room: () => ({ slots: Object.fromEntries((attempts ? world.hosts : [world.hosts[1]!]).map(h => [h, 1])), skipped: [] }),
      sleep: async () => { fenced = true; },
      remote: { leaseMs: 1, ready: async () => true, async run(host, unit) {
        attempts++; hosts.add(host); brains.push(unit.brain!);
        assert.ok(heads.has(unit.base!), 'A member starts from a pushed union head'); assert.equal(unit.pr, undefined);
        if (!faulted && ((mode === 'RECLAIM' && unit.verb === 'make') || (mode === 'VERIFY' && unit.goal.includes(': verify.')))) {
          faulted = true; lost = unit.goal.split('\n')[0]!;
          if (mode === 'RECLAIM') return { state: 'lost', detail: 'synthetic mid-slice reclaim' };
          return { state: 'finished', envelope: { measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 30, source: 'synthetic' }, answeredBy: [{ provider: world.bodies[0]!, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider: world.bodies[0]!, billing: 'subscription' }, state: 'failed', summary: 'synthetic verification failure', id: 'failed', goal: unit.goal, lane: '', workerId: '', left: [] } };
        }
        if (mode === 'RECLAIM' && faulted && unit.goal.split('\n')[0] === lost) assert.ok(fenced); // its retry waits for the fence, the others do not
        const sha = (++serial).toString(16).padStart(40, '0');
        deliveries.set(`refs/heads/${unit.branch}`, sha);
        return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [],
          state: 'done', summary: 'done', pid: serial,
          measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
          answeredBy: [{ provider: world.bodies[unit.goal.includes(': review.') ? 1 : 0]!, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider: world.bodies[unit.goal.includes(': review.') ? 1 : 0]!, billing: mode === 'MISSING' ? '' : 'subscription' },
          code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
            tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
      } },
    });
    const result = await runUnionImplementation(join(ctx.universeRoot, mode), 'fixture-cell', 'Union change', {
      git, start, hosts: () => world.hosts, clock: { now: () => clock, wait: async ms => { clock += ms; await Bun.sleep(0); } }, now: (() => { let tick = 0; return () => mode === 'ZERO-TIME' ? 0 : tick++ * 3_600_000; })(),
      decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })),
      brain: (_role, _i, level = 0) => ({ family: world.bodies[level], model: `${world.brain}-${level}`, route: world.brain } as ElanBrain),
      door: { async open(need, _brain, launch) { leases.add(need.lease); const handle = await launch();
        return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; },
        release(_organ, lease) { leases.delete(lease); } },
      pr: async () => { prs++; return 42; }, autopsy: async () => 'retry',
      accept: (pr, pin) => acceptUnion(pr, pin, {
        owns: () => true,
        now: () => checks, wait: async () => {},
        view: async () => ({ number: pr, headRefOid: pin,
          url: world.prUrl, state: lands ? 'MERGED' : 'OPEN', mergeCommit: lands ? { oid: head } : null }),
        cheap: async () => { checks++; return { verdict: checks === 1 ? 'unmeasured' : 'green', detail: 'synthetic cheap-check receipt' }; },
        land: async () => { lands++; return { landed: [{ pr, head: pin, mergeSha: head }] }; },
      }, 10),
    }, `accept-${mode}`);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(leases.size, 0);
    const cost = result.cost;
    assert.equal(cost.rows.length, mode === 'VERIFY' || mode === 'RECLAIM' ? 6 : 5);
    assert.equal(cost.measuredSubscriptionMinutes, mode === 'MISSING' ? 0 : mode === 'VERIFY' ? 330 : 300);
    assert.equal(cost.complete, mode !== 'MISSING' && mode !== 'RECLAIM');
    assert.equal(cost.subscriptionMinutesPerWallHour,
      ['MISSING', 'RECLAIM', 'ZERO-TIME'].includes(mode) ? null : mode === 'VERIFY' ? 330 : 300);
    assert.equal(cost.usd, null); assert.equal(cost.quotaUsage, null);
    if (mode === 'VERIFY') assert.equal(cost.rows.find(r => r.outcome === 'failed')?.minutes, 30);
    if (mode === 'RECLAIM') assert.equal(cost.rows[1]?.outcome, 'unmeasured');
    if (mode === 'MISSING' || mode === 'RECLAIM') assert.ok(cost.next);
    const persisted = JSON.parse(readFileSync(join(ctx.universeRoot, mode, 'union-receipts.jsonl'), 'utf8').trim());
    assert.deepEqual(persisted.cost, cost);
    ctx.recorder.event('union.cost', { mode, prs, lands, status: result.status, cost });
    return { ok: true };
  },
}));
