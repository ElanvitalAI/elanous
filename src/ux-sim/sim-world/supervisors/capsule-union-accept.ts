import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { unionImplPolicy, type UnionImplPorts } from '../../../kit/elan-organ/union-impl.js';
import { liveUnionImplementation } from '../../../kit/elan-organ/union-impl-live.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';
import { simWorldScenarios as placementScenes } from './capsule-spot-union.js';
import type { SimWorldScenario } from '../types.js';

const modes = ['PROOF', 'RECLAIM', 'VERIFY', 'QUEUE', 'CHEAP-RED', 'STALE-HEAD', 'BAD-RECEIPT', 'PR-ONLY', 'LIVE-WIRING'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: mode === 'LIVE-WIRING' ? 'UNION-PR-ONLY-LIVE-WIRING' : `GOAL-CAPSULE-UNION-LIVE-ACCEPT-AND-PACK-${mode}`, title: `Spot union acceptance: ${mode}`,
  async run(ctx) {
    const owners = new Map<string, string>();
    loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT, (id, source) => owners.set(id, source));
    for (const scene of [...placementScenes, ...simWorldScenarios])
      assert.ok(owners.get(scene.id)?.endsWith('/packs/supervisors/fleet-capsule-union-live-accept.yaml'), `Pack owner missing: ${scene.id}`);
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8')) as {
      hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string;
    };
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
      room: () => ({ slots: mode === 'QUEUE' ? {} : Object.fromEntries((attempts ? world.hosts : [world.hosts[1]!]).map(h => [h, 1])), skipped: [] }),
      sleep: async () => { fenced = true; },
      remote: { leaseMs: 1, ready: async () => true, async run(host, unit) {
        attempts++; hosts.add(host); brains.push(unit.brain!);
        assert.ok(heads.has(unit.base!), 'A member starts from a pushed union head'); assert.equal(unit.pr, undefined);
        if (!faulted && ((mode === 'RECLAIM' && unit.verb === 'make') || (mode === 'VERIFY' && unit.goal.includes(': verify.')))) {
          faulted = true; lost = unit.goal.split('\n')[0]!;
          if (mode === 'RECLAIM') return { state: 'lost', detail: 'synthetic mid-slice reclaim' };
          return { state: 'finished', envelope: { state: 'failed', summary: 'synthetic verification failure', id: 'failed', goal: unit.goal, lane: '', workerId: '', left: [] } };
        }
        if (mode === 'RECLAIM' && faulted && unit.goal.split('\n')[0] === lost) assert.ok(fenced); // its retry waits for the fence, the others do not
        const sha = (++serial).toString(16).padStart(40, '0');
        deliveries.set(`refs/heads/${unit.branch}`, sha);
        return { state: 'finished', envelope: { id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [],
          state: 'done', summary: 'done', pid: serial, reply: 'Synthetic member findings.',
          measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
          answeredBy: [{ provider: world.bodies[unit.goal.includes(': review.') ? 1 : 0]!, model: unit.brain! }], selectedBrain: { name: unit.brain!, model: unit.brain!, provider: world.bodies[unit.goal.includes(': review.') ? 1 : 0]!, billing: 'subscription' },
          code: { kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
            tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } } };
      } },
    });
    const runnerPorts: Omit<UnionImplPorts, 'accept'> = {
      git, start, hosts: () => world.hosts, clock: { now: () => clock, wait: async ms => { clock += ms; await Bun.sleep(0); } },
      decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })),
      brain: (_role, _i, level = 0) => ({ family: world.bodies[level], model: `${world.brain}-${level}`, route: world.brain } as ElanBrain),
      door: { async open(need, _brain, launch) { leases.add(need.lease); const handle = await launch();
        return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; },
        release(_organ, lease) { leases.delete(lease); } },
      pr: async () => { prs++; return 42; }, autopsy: async () => 'retry',
    };
    for (const [landOption, share] of (mode === 'PR-ONLY' || mode === 'LIVE-WIRING') ? [[undefined, 0], [true, 0], [true, 42], [true, 43]] as const : [[true, 43]] as const) {
    head = world.base; serial = prs = lands = checks = attempts = 0; faulted = fenced = false; clock = 0; lost = ''; deliveries.clear(); heads.clear(); heads.add(world.base); calls.length = 0; hosts.clear(); brains.length = 0; leases.clear();
    const result = await liveUnionImplementation(ctx.universeRoot, `accept-${mode}`, 'Synthetic', '',
      { units: ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: `${role} ${i}` })), land: landOption },
      () => ({ policy: { ...unionImplPolicy(), live_enabled: true }, hosts: ["sim-host"] }), {
        share: () => share,
        ports: {
          now: () => checks, wait: async () => {},
          view: async () => ({ number: 42, headRefOid: mode === 'STALE-HEAD' ? world.base : head,
            url: world.prUrl, state: lands ? 'MERGED' : 'OPEN', mergeCommit: lands ? { oid: head } : null }),
          cheap: async () => { checks++; return { verdict: mode === 'CHEAP-RED' ? 'red' : checks === 1 ? 'unmeasured' : 'green', detail: 'synthetic cheap-check receipt' }; },
          land: async () => { lands++; return { landed: [{ pr: 42, head, mergeSha: mode === 'BAD-RECEIPT' ? world.base : head }] }; },
        }, runnerPorts, branch: `accept-${mode}`,
      });
    assert.ok('verbs' in result, 'Live union must return an implementation receipt, not a dry-run or pre-dispatch queue');
    const shouldLand = (mode === 'PR-ONLY' || mode === 'LIVE-WIRING') ? share === 43 : (['PROOF', 'RECLAIM', 'VERIFY'].includes(mode) || mode === 'BAD-RECEIPT');
    const success = (mode === 'PR-ONLY' || mode === 'LIVE-WIRING') ? shouldLand : ['PROOF', 'RECLAIM', 'VERIFY'].includes(mode);
    assert.equal(result.ok, success, JSON.stringify(result)); assert.equal(leases.size, 0);
    assert.equal(prs, mode === 'QUEUE' ? 0 : 1);
    assert.equal(lands, shouldLand ? 1 : 0);
    assert.equal(result.acceptance?.landed, (mode === 'PR-ONLY' || mode === 'LIVE-WIRING') ? shouldLand : success ? shouldLand : undefined);
    if (success) {
      assert.equal(result.prUrl, world.prUrl); assert.equal(result.acceptance?.head, head);
      assert.equal(result.hosts, mode === 'RECLAIM' ? 2 : 3);
      assert.equal(result.members.length, 5); assert.equal(checks, shouldLand ? 2 : 1);
      for (const row of result.members) { assert.equal(row.gbHours, 1); assert.ok(row.brain); assert.ok(row.body); assert.ok(row.host); }
    }
    if (mode === 'QUEUE') { assert.equal(result.status, 'QUEUED'); assert.equal(result.next, 'queue'); assert.equal(attempts, 0); }
    if (mode === 'VERIFY') { assert.equal(result.verbs.find(r => r.role === 'verify' && r.ok)?.ladderLevel, 1); assert.ok(brains.includes(`${world.brain}-1`)); }
    if (mode === 'RECLAIM') assert.ok(fenced);
    assert.equal(calls.filter(c => c[0] === 'merge').length, mode === 'QUEUE' ? 0 : 2);
    ctx.recorder.event('union.acceptance', { mode, prs, lands, status: result.status, members: result.members });
    }
    return { ok: true };
  },
}));
