import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['PROOF', 'EARLY-WAKE', 'REPEATED', 'MISSING-RESET', 'STALE-RESET', 'DISTANT-RESET'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-M5-UNION-QUOTA-RESET-RESUME-${mode}`, title: `Subscription reset recovery: ${mode}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      startedAt: string; hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string;
    };
    let now = Date.parse(world.startedAt), head = world.base, serial = 0, faults = 0, waits = 0, prs = 0;
    const reset = now + 10000, leases = new Set<string>(), seenLeases = new Set<string>();
    const calls: { role: string; at: number; base: string; brain: string }[] = [];
    const deliveries = new Map<string, string>();
    const root = join(ctx.universeRoot, mode);
    const git = (args: readonly string[]) => {
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'change.ts\0';
      if (args[0] === 'merge') head = args.at(-1)!;
      return '';
    };
    const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, {
      code: () => true, source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain, git,
      room: () => ({ slots: Object.fromEntries(world.hosts.map(h => [h, 1])), skipped: [] }),
      sleep: async () => {},
      remote: { leaseMs: 1, ready: async () => true, async run(_host, unit) {
        const role = /Union fixture-cell: (\w+)\./.exec(unit.goal)![1]!;
        calls.push({ role, at: now, base: unit.base!, brain: unit.brain! });
        assert.equal(unit.base, head);
        // Review is normally terminal on failure: quota recovery must preserve its independent brain too.
        if (role === 'review' && (faults === 0 || mode === 'REPEATED')) {
          faults++;
          const message = mode === 'MISSING-RESET' ? 'Subscription quota exhausted' :
            `Subscription quota exhausted; resets at ${new Date(mode === 'STALE-RESET' ? now - 1 :
              mode === 'DISTANT-RESET' ? now + 8 * 86400000 : faults > 1 ? now + 10000 : reset).toISOString()}`;
          return { state: 'finished', envelope: { state: 'failed', summary: message, id: 'quota', goal: unit.goal,
            lane: '', workerId: '', left: [] } };
        }
        const sha = (++serial).toString(16).padStart(40, '0');
        deliveries.set(`refs/heads/${unit.branch}`, sha);
        return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [],
          state: 'done', summary: 'done', pid: serial,
          measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
          answeredBy: [{ provider: world.bodies[role === 'review' ? 1 : 0]!, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider: world.bodies[role === 'review' ? 1 : 0]!, billing: 'subscription' },
          code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
            tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
      } },
    });
    const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
      git, start,
      clock: { now: () => now, async wait(ms) {
        assert.equal(leases.size, 0, 'No writer lease may be retained during quota wait');
        waits++;
        if (mode !== 'EARLY-WAKE' || waits > 1) now += ms;
      } },
      decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role })),
      brain: (_role, _i, level = 0) => ({ family: world.bodies[level], model: `${world.brain}-${level}`, route: world.brain } as ElanBrain),
      door: { async open(need, _brain, launch) {
        assert.ok(!seenLeases.has(need.lease), 'A resumed member requires a fresh lease');
        seenLeases.add(need.lease); leases.add(need.lease);
        const handle = await launch();
        return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle };
      }, release(_organ, lease) { assert.ok(leases.delete(lease)); } },
      pr: async () => { prs++; return 42; }, autopsy: async () => 'needs-human',
      accept: async (pr, pin) => ({ pr, head: pin, url: world.prUrl, mergeSha: pin, checks: 'green', landed: true }),
    }, `quota-${mode}`);
    const success = mode === 'PROOF' || mode === 'EARLY-WAKE';
    assert.equal(result.ok, success, JSON.stringify(result));
    assert.equal(prs, 1, 'Checked work becomes a PR even when the review cannot finish'); assert.equal(result.status, success ? 'PASS' : 'PARTIAL'); assert.equal(leases.size, 0);
    assert.equal(result.leasesLeft, 0);
    assert.deepEqual(calls.filter(c => c.role !== 'review').map(c => c.role), ['research', 'make', 'make', 'verify']);
    const reviews = calls.filter(c => c.role === 'review');
    const recoverable = success || mode === 'REPEATED';
    assert.equal(reviews.length, recoverable ? 2 : 1);
    if (recoverable) {
      assert.equal(reviews[1]!.at, reset);
      assert.equal(reviews[1]!.base, reviews[0]!.base); assert.equal(reviews[1]!.brain, reviews[0]!.brain);
      assert.ok(waits >= (mode === 'EARLY-WAKE' ? 3 : 2));
    } else assert.equal(waits, 0);
    const receipts = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    assert.deepEqual(receipts.filter(r => r.kind === 'union-quota').map(r => r.state), recoverable ? ['waiting', 'resumed'] : []);
    if (!success) { assert.equal(result.next, 'needs-human'); assert.match(result.failure!, /Subscription quota cannot resume/); }
    ctx.recorder.event('union.quota-proof', { mode, waits, faults, prs, status: result.status });
    return { ok: true };
  },
}));
