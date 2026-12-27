import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import { unionReviewRoute } from '../../../kit/elan-organ/union-impl-live.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['OVERLAP', 'KILL-ONE', 'LATE-ROOM', 'NO-ROOM', 'REVIEW-STOPPED', 'REVIEWER'] as const;
const MAKERS = 5;
/** Five makers, one check, one review. A maker ends only when `together` makers have started, or after a short real wait if they never do. */
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-UNION-MEMBERS-RUN-TOGETHER-${mode}`, title: `Union members run at the same time: ${mode}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string;
    };
    if (mode === 'REVIEWER') {
      const asked: string[] = [];
      const door = { policy: () => ({ policy: null, errors: [] }), ask: (i: { role: string; host: string; admit?: (c: { provider: string }) => string | null }) => {
        asked.push(`${i.role}@${i.host}`);
        // The first host answers only with the makers' own provider.
        const provider = i.host === world.hosts[0] ? world.bodies[0]! : world.bodies[1]!;
        const no = i.admit?.({ provider });
        return no ? { ok: false, refused: no, skipped: [] } : { ok: true, id: `route-${provider}`, provider };
      } } as unknown as NonNullable<Parameters<typeof unionReviewRoute>[2]>;
      const makers = new Set([world.bodies[0]!]);
      assert.deepEqual(unionReviewRoute(world.hosts.slice(0, 2), makers, door), { id: `route-${world.bodies[1]}`, host: world.hosts[1] });
      assert.deepEqual(asked, [`review@${world.hosts[0]}`, `review@${world.hosts[1]}`]);
      assert.match((unionReviewRoute(world.hosts.slice(0, 1), makers, door) as { refused: string }).refused, /wrote the change/);
      return { ok: true };
    }
    let head = world.base, serial = 0, prs = 0, note: string | undefined, now = 0, running = 0, most = 0, started = 0, killed = false;
    const together = mode === 'LATE-ROOM' ? 2 : MAKERS;
    let open!: () => void; const all = new Promise<void>(resolve => { open = resolve; });
    const deliveries = new Map<string, string>(), leases = new Set<string>(), tries = new Map<string, number>(), merged: string[] = [], makers = new Set<string>();
    const git = (args: readonly string[]) => {
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'change.ts\0';
      if (args[0] === 'merge') { head = args.at(-1)!; merged.push(head); }
      return '';
    };
    const slots = (): Record<string, number> => {
      const [a, b, c] = world.hosts as [string, string, string];
      if (mode === 'NO-ROOM') return {};
      if (mode === 'LATE-ROOM') return now < 60_000 ? {} : now < 120_000 ? { [a]: 2 } : { [a]: 2, [b]: 2, [c]: 1 };
      return { [a]: 3, [b]: 2, [c]: 1 };
    };
    const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, {
      code: () => true, source: () => ({ branch: world.branch, base: world.base }), localHost: world.captain, git,
      room: () => ({ slots: slots(), skipped: [] }), sleep: async () => {},
      remote: { leaseMs: 1, ready: async () => true, async run(host, unit) {
        const role = /Union fixture-cell: (\w+)\./.exec(unit.goal)![1]!, name = unit.goal.split('\n')[0]!;
        tries.set(name, (tries.get(name) ?? 0) + 1);
        const done = (state: 'done' | 'failed', provider: string) => {
          const sha = (++serial).toString(16).padStart(40, '0'); deliveries.set(`refs/heads/${unit.branch}`, sha);
          return { state: 'finished' as const, envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [], state, summary: state, pid: serial,
            measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
            answeredBy: [{ provider: provider, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider, billing: 'subscription' },
            code: { kind: 'CODE' as const, branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
              tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
        };
        if (role !== 'make') {
          assert.equal(running, 0, `${role} started while a maker still ran`);
          if (role === 'verify') assert.ok(!makers.has(host));
          assert.equal(unit.base, head, `${role} reads the merged work`);
          return done(role === 'review' && mode === 'REVIEW-STOPPED' ? 'failed' : 'done', world.bodies[role === 'review' ? 1 : 0]!);
        }
        makers.add(host); assert.ok(makers.size < world.hosts.length, 'Makers leave one host free for the check');
        running++; most = Math.max(most, running); if (++started >= together) open();
        await Promise.race([all, Bun.sleep(300)]);
        if (mode === 'KILL-ONE') {
          if (name === 'make-1' && !killed) { killed = true; running--; return { state: 'lost' as const, detail: 'synthetic kill' }; }
          await Bun.sleep(20); // the others still run when it dies
        }
        running--;
        return done('done', world.bodies[0]!);
      } },
    });
    const result = await runUnionImplementation(join(ctx.universeRoot, mode), 'fixture-cell', 'Union change', {
      git, start, hosts: () => Object.keys(slots()), clock: { now: () => now, wait: async ms => { now += ms; await Bun.sleep(2); } },
      decompose: async () => [...Array.from({ length: MAKERS }, (_, i) => ({ id: `m${i}`, role: 'make', goal: `make-${i}` })),
        { id: 'r', role: 'research', goal: 'research' }, { id: 'v', role: 'verify', goal: 'verify' }, { id: 'w', role: 'review', goal: 'review' }],
      brain: (_role, i, level = 0) => ({ family: world.bodies[level], model: `${world.brain}-${level}`, route: `${world.brain}-${i % 2}` } as ElanBrain),
      door: { async open(need, _brain, launch) { assert.ok(!leases.has(need.lease)); leases.add(need.lease); const handle = await launch();
        return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; },
        release(_organ, lease) { assert.ok(leases.delete(lease), 'released once'); } },
      pr: async (_b, _c, _g, why) => { prs++; note = why; return 42; }, autopsy: async () => 'retry',
      accept: async (pr, pin) => ({ pr, head: pin, url: world.prUrl, mergeSha: pin, checks: 'unmeasured', landed: true }),
    }, `together-${mode}`);
    assert.equal(leases.size, 0);
    if (mode === 'NO-ROOM') { assert.equal(result.status, 'QUEUED'); assert.equal(prs, 0); assert.equal(serial, 0); return { ok: true }; }
    assert.equal(prs, 1);
    if (mode === 'REVIEW-STOPPED') { assert.equal(result.ok, false); assert.equal(result.status, 'PARTIAL'); assert.match(note!, /ordinary PR/); assert.equal(merged.length, 7); return { ok: true }; }
    assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(note, undefined); assert.equal(merged.length, 8);
    assert.ok(most >= together, `at most ${most} makers ran together`);
    assert.deepEqual([...tries].filter(([, n]) => n > 1), mode === 'KILL-ONE' ? [['make-1', 2]] : []);
    for (const row of result.verbs.filter(r => r.ok)) assert.ok(row.startedAt && row.endedAt && row.host && row.brain);
    ctx.recorder.event('union.together', { mode, most, status: result.status });
    return { ok: true };
  },
}));
