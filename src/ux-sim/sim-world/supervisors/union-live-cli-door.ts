import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { Command } from 'commander';
import { registerFleetUnion, readUnionReceipts } from '../../../cli/fleet-union-cli.js';
import { liveUnionImplementation, unionHostFilter } from '../../../kit/elan-organ/union-impl-live.js';
import { unionMemberBody } from '../../../kit/elan-organ/union-impl.js';
import { unionImplPolicy, runUnionImplementation } from '../../../kit/elan-organ/union-impl.js';
import { filterCaptainRoom, guardianCaptainRemote } from '../../../kit/elan-organ/captain-readiness.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as acceptance } from './capsule-union-accept.js';

const modes = ['PROOF', 'AVOID', 'SCOPE', 'EMPTY', 'CAPSULE', 'RECEIPTS', 'HOST-LOSS', 'RETURNED-SCOPE'] as const;
export const simWorldScenarios: readonly SimWorldScenario[] = modes.map(mode => ({
  id: `GOAL-UNION-LIVE-CLI-DOOR-${mode}`, title: `Union CLI contract: ${mode}`,
  async run(ctx) {
    const world = parse(readFileSync(join(import.meta.dir, 'capsule-spot-union.facts.yaml'), 'utf8'));
    const policy = unionImplPolicy(), paths = 'docs/scratch/**';
    const units = ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role, files: [`docs/scratch/${i}.md`] }));
    const hostFact = (host: string, preemptible = true): HostFact => ({ host, preemptible, tags: preemptible ? ['billing:spot'] : [],
      roles: ['hand'], paid: true, paidApproved: true, hq: false, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' });
    const facts = { hosts: (world.hosts as string[]).map(h => hostFact(h)) };
    const room = { slots: Object.fromEntries(world.hosts.map((h: string) => [h, 1])), skipped: [] };
    const plan = (opts = {}) => ({ policy: { ...policy, live_enabled: false }, hosts: Object.keys(filterCaptainRoom(room, facts, unionHostFilter(opts)).slots) });
    const output: any[] = [];
    const root = ctx.universeRoot;
    const cli = (execute: typeof liveUnionImplementation, receiptRoot = root) => {
      const program = new Command();
      registerFleetUnion(program.command('fleet'), { root: () => receiptRoot, execute, print: r => output.push(r) });
      return (args: string[]) => program.parseAsync(['fleet', 'union', ...args], { from: 'user' });
    };
    if (['PROOF', 'SCOPE', 'EMPTY'].includes(mode)) {
      const file = join(root, 'slices.json');
      writeFileSync(file, JSON.stringify(mode === 'EMPTY' ? [] : mode === 'SCOPE' ? units.map(u => ({ ...u, files: ['src/forbidden.ts'] })) : units));
      const run = cli((r, c, g, repo, opts) => liveUnionImplementation(r, c, g, repo, opts, plan));
      const args = ['plan', '--cell', 'fixture', '--slices', file, '--paths', paths, '--body', 'capsule'];
      if (mode === 'PROOF') {
        await run(args);
        assert.equal(output[0].members, 5); assert.ok(output[0].captain);
        assert.deepEqual(output[0].hosts, world.hosts); assert.deepEqual(output[0].slices, units);
        assert.deepEqual(output[0].bodies.map((b: any) => b.body), units.map((u, i) => unionMemberBody(u.role, i === 2 ? 1 : 0)));
      } else await assert.rejects(run(args), mode === 'EMPTY' ? /Invalid union decomposition/ : /outside --paths/);
      assert.equal(existsSync(join(root, 'union-receipts.jsonl')), false);
    } else if (mode === 'AVOID') {
      const filter = unionHostFilter({ hosts: world.hosts, avoid: [world.hosts[0].toUpperCase()] });
      assert.deepEqual(Object.keys(filterCaptainRoom(room, facts, filter).slots), world.hosts.slice(1));
      assert.deepEqual(filterCaptainRoom(room, facts, { avoid: world.hosts }).slots, {});
      facts.hosts[0] = { ...facts.hosts[0]!, tags: [policy.exclude_tags[0]] };
      facts.hosts.push(hostFact(world.captain, false));
      const mixed = { ...room, slots: { ...room.slots, [world.captain]: 1 } };
      assert.deepEqual(Object.keys(filterCaptainRoom(mixed, facts, unionHostFilter({})).slots), world.hosts.slice(1));
      assert.deepEqual(Object.keys(filterCaptainRoom(room, facts, { hosts: [world.hosts[1]] }).slots), [world.hosts[1]]);
    } else if (mode === 'RECEIPTS') {
      await acceptance[0]!.run(ctx);
      await cli(liveUnionImplementation)(['receipts']);
      assert.equal(output[0][0].members.length, 5);
      for (const member of output[0][0].members) { assert.equal(member.gbHours, 1); assert.equal(member.ladderLevel, 0); }
    } else if (mode === 'RETURNED-SCOPE') {
      let merges = 0, launches = 0;
      const head = 'b'.repeat(40), brain = { family: world.bodies[0], model: world.brain, route: world.brain } as ElanBrain;
      const result = await runUnionImplementation(root, 'fixture', 'scope', {
        decompose: async () => units, brain: () => brain,
        git: args => args[0] === 'rev-parse' ? world.base : args[0] === 'ls-remote' ? `${head}\trefs/heads/member` : args[0] === 'rev-list' ? '1' : args[0] === 'diff' ? 'src/forbidden.ts\0' : args[0] === 'merge' ? String(++merges) : '',
        start: async () => ({ elan: 'capsule', host: world.hosts[launches++ % world.hosts.length], done: Promise.resolve({ verdict: 'done', reason: '', artifacts: [], pid: 1,
          bodyKind: world.bodies[0], selectedBrain: world.brain, gbHours: 1, report: { kind: 'REPORT', text: 'Research completed.' }, code: { kind: 'CODE', branch: 'member', base: world.base, head,
            files: ['src/forbidden.ts'], tests: { head, command: 'test', exitCode: 0, receipt: 'pass' } } }) }),
        door: { open: async (_n, _b, launch) => { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, handle }; }, release() {} },
        pr: async () => { throw Error('Unexpected PR'); }, accept: async () => { throw Error('Unexpected landing'); }, autopsy: async () => 'needs-human',
      }, 'scope-return', paths);
      assert.equal(result.ok, false); assert.match(result.failure!, /outside --paths/); assert.equal(merges, 0);
      assert.equal(readUnionReceipts(root)[0].status, 'FAIL');
    } else {
      let dispatched = 0;
      const body = unionMemberBody('research', 0, 0, 'capsule');
      assert.equal(body, 'child-harness');
      const remote = guardianCaptainRemote({ leaseMs: 1, ready: async () => true, run: async () => {
        dispatched++;
        return { state: 'finished', envelope: { id: 'member', goal: '', lane: '', workerId: 'capsule', left: [], state: 'done', summary: '',
          measurement: { driver: body, rss_mb: 1024, minutes: 60, source: 'synthetic' }, answeredBy: [{ provider: world.bodies[0], model: world.brain }], selectedBrain: { name: world.brain, model: world.brain, provider: world.bodies[0], billing: 'subscription' } } };
      } }, () => mode === 'HOST-LOSS' ? { slots: {}, skipped: ['synthetic preemption'] } : room);
      const start = captainCodeStart(async () => { throw Error('Unexpected local body'); }, { code: () => true,
        source: () => ({ branch: world.branch, base: world.base }), room: () => room, localHost: world.captain, remote, sleep: async () => {} });
      const result = await start({ organ: 'union', lease: 'member', role: 'make', template: 'dev-mission', lane: null,
        goal: 'synthetic capsule', units: [units[0]!], brain: { model: world.brain } as ElanBrain });
      if (mode === 'HOST-LOSS') { assert.ok('refused' in result); assert.equal(dispatched, 0); }
      else { assert.ok('done' in result); assert.ok(world.hosts.includes(result.host)); assert.equal((await result.done).gbHours, 1); assert.equal(dispatched, 1); }
    }
    ctx.recorder.event('union.cli', { mode, ok: true });
    return { ok: true };
  },
}));
