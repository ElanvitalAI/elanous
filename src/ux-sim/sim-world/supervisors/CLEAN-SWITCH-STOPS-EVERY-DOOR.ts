import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanDecision, loadRoomPolicy, roomList, roomTick } from '../../../guardian/host-room.js';
import { handWorktreeAgeGc } from '../../../kit/hand-workspace/cli.js';
import { liveHandWtAgeDeps, loadHandWtAgePolicy } from '../../../kit/reap/hand-wt-age.js';
import { fakeKit, runOpts } from '../../../kit/homeostasis/scenes.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { diskReclaimDoor, loadWorldRowsPolicy } from '../../../kit/res-organs/world-rows-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAN-SWITCH-STOPS-EVERY-DOOR', title: 'Every door obeys the same host-room switch',
  async run(ctx) {
    try {
      const root = ctx.universeRoot, host = 'worker', p = { ...loadRoomPolicy(), clean: 0 as const, clean_host: '' };
      const receipt = { schema: 'hand-wt-age-receipt/1', removed: ['/synthetic/ended'], freedBytes: 0 };
      const assertNoRemovalFlags = (commands: readonly string[], context: string) => {
        assert.ok(commands.length > 0, `${context}: expected at least one door call, observed none`);
        for (const command of commands) for (const flag of ['--apply', '--detach', '--last']) {
          assert.ok(!command.includes(flag), `${context}: expected no ${flag}, observed ${command}`);
        }
      };
      assert.equal(cleanDecision(p, host).allowed, false);
      assert.equal(cleanDecision({ ...p, clean_host: 'other, worker, ' }, host).allowed, true);
      assert.equal(cleanDecision(null, host).value, 'host-room.yaml#clean=unknown');
      // `clean: 1` is for rented servers: a machine of our own, HQ, or a host nobody knows is a no, and it is still only asked for its list.
      const on1 = { ...p, clean: 1 as const }, says = (facts?: Parameters<typeof cleanDecision>[2]) => cleanDecision(on1, host, facts).allowed;
      assert.deepEqual([says({ paid: true }), says({ preemptible: true }), says({ tags: ['cloud:sim'] })], [true, true, true]);
      assert.deepEqual([says(), says({}), says({ tags: ['capability:mac'] }), says({ tags: ['cloud:sim', 'billing:owned'] }), says({ paid: true, hq: true })], [false, false, false, false, false]);
      const mixed = join(root, 'heal-mixed'), sent: string[] = []; mkdirSync(mixed, { recursive: true });
      const sim = (name: string, paid: boolean) => ({ host: name, hq: false, paid, paidApproved: paid, roles: ['hand' as const], health: 'healthy' as const, priority: 0, ncpu: null, note: null, source: 'default' as const, state: 'active' as const });
      const mixedDeps: Parameters<typeof roomTick>[1] = { policy: { ...on1, test_folders_host: '' }, ledger: join(mixed, 'world.jsonl'), now: () => new Date(), hosts: [sim('own-mac', false), sim('rented', true)],
        ssh: async (h, command) => { if (command.includes('gc --worktrees')) sent.push(`${h}${command.includes('--detach') ? ' removes' : ' lists'}`); return { status: 0, stderr: '', startMs: 0, endMs: 0,
          stdout: command.includes('gc --worktrees') ? JSON.stringify(receipt) : 'FREE 1048576\nTOTAL 104857600\nRAM 16777216\nSWAP 0\nAVAIL 8388608' }; } };
      await roomTick(mixed, mixedDeps); await roomList(mixed, mixedDeps);
      assert.deepEqual(sent, ['rented removes', 'own-mac lists']);
      const file = join(root, 'loop-agents/heal/room.json'); mkdirSync(join(root, 'loop-agents/heal'), { recursive: true });
      writeFileSync(file, JSON.stringify({ hosts: { [host]: { stage: 'stop', since: '2020-01-01' } }, unmeasured: [] }));
      const calls: string[] = [];
      await roomList(root, { policy: p, hosts: [{ host, hq: false, paid: false, paidApproved: false, roles: [], health: 'healthy', priority: 0, ncpu: null, note: null, source: 'default' }], now: () => new Date(), ssh: async (_h, command) => {
        calls.push(command); return { status: 0, stdout: JSON.stringify(receipt), stderr: '', startMs: 0, endMs: 0 };
      } });
      assert.equal(calls.length, 1); assert.ok(!calls[0]!.includes('--apply') && !calls[0]!.includes('--detach'));
      for (const enabled of [{ ...p, clean: 1 as const }, { ...p, clean_host: 'other, worker, ' }]) {
        const onRoot = join(root, `heal-${enabled.clean}`); mkdirSync(onRoot, { recursive: true });
        const onCalls: string[] = [];
        await roomTick(onRoot, { policy: { ...enabled, test_folders_host: '' }, ledger: join(onRoot, 'world.jsonl'), now: () => new Date(),
          hosts: [{ host, hq: false, paid: true, paidApproved: true, roles: ['hand'], health: 'healthy', priority: 0, ncpu: null, note: null, source: 'default', state: 'active' }],
          ssh: async (_h, command) => { onCalls.push(command); return { status: 0, stderr: '', startMs: 0, endMs: 0,
            stdout: command.includes('gc --worktrees') ? JSON.stringify({ schema: 'hand-wt-age-answer/1', last: null }) : 'FREE 1048576\nTOTAL 104857600\nRAM 16777216\nSWAP 0\nAVAIL 8388608' }; } });
        assert.ok(onCalls.some(command => command.includes('--last --detach --allowed-by host-room.yaml#clean')));
      }
      for (const by of ['GUARDIAN', 'RUN-DOCTOR']) {
        for (const enabled of [{ ...p, clean: 1 as const }, { ...p, clean_host: 'other, worker, ' }]) {
        const allowed = fakeKit([host]); allowed.disk[host] = 99; allowed.ports.hosts = () => [{ host, hq: false, paid: true, health: 'healthy', note: null }]; allowed.ports.roomPolicy = () => enabled;
        runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', allowed.ports, runOpts('GUARDIAN', 'disk-pressure'));
        assert.ok(allowed.doors.some(x => x.includes('--worktrees --apply --allowed-by')));
      }
      const kit = fakeKit([host]); kit.disk[host] = 99; kit.ports.hosts = () => [{ host, hq: false, health: 'healthy', note: null }]; kit.ports.roomPolicy = () => p;
        const run = kit.ports.runDoor;
        kit.ports.runDoor = (h, a) => { const r = run(h, a); return a.includes('--worktrees') ? r : { ok: false, line: '--seat <seat> (tmp pass) or --worktrees' }; };
        const result = runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', kit.ports, runOpts(by, 'disk-pressure'));
        assert.ok(result.done && !result.failed.length); assert.ok(kit.doors.some(x => x.endsWith('gc --worktrees')));
        assertNoRemovalFlags(kit.doors, `${by} clean=0`);
        assert.ok(kit.rows.some(row => JSON.stringify(row).includes('host-room.yaml#clean=0')));
      }
      for (const enabled of [{ ...p, clean: 1 as const }, { ...p, clean_host: 'other, worker, ' }]) {
        const allowed = fakeKit([host]); allowed.disk[host] = 99; allowed.ports.hosts = () => [{ host, hq: false, paid: true, health: 'healthy', note: null }]; allowed.ports.roomPolicy = () => enabled;
        runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', allowed.ports, runOpts('GUARDIAN', 'disk-pressure'));
        assert.ok(allowed.doors.some(x => x.includes('--worktrees --apply --allowed-by')));
      }
      const kit = fakeKit([host]); kit.disk[host] = 99; kit.ports.hosts = () => [{ host, hq: false, health: 'healthy', note: null }]; kit.ports.roomPolicy = () => null;
      runPlaybook('graphs/loop-agents/guardian/homeostasis/disk-pressure.yaml', 'K-GUARDIAN-DUTY-DISK', kit.ports, runOpts('GUARDIAN', 'disk-pressure'));
      assert.ok(kit.doors.some(x => x.endsWith('gc --worktrees')));
      assertNoRemovalFlags(kit.doors, 'GUARDIAN clean=unknown');
      assert.ok(kit.rows.some(row => JSON.stringify(row).includes('host-room.yaml#clean=unknown')));
      const world = loadWorldRowsPolicy(), door = world.doors['disk-reclaim']!;
      let argv: readonly string[] = [];
      const off = diskReclaimDoor(root, door, { target: host }, world.forbidArgv, a => { argv = a; return { status: 0, out: '/synthetic/ended' }; }, p);
      assert.ok(off.ok && off.line.includes('clean=0') && off.line.includes('/synthetic/ended'));
      assert.ok(!argv.join(' ').includes('--detach'));
      const offDoors: string[] = [];
      diskReclaimDoor(root, door, { target: host }, world.forbidArgv, a => { offDoors.push(a.join(' ')); return { status: 0, out: '/synthetic/ended' }; }, p);
      assertNoRemovalFlags(offDoors, 'board clean=0');
      const unknown = diskReclaimDoor(root, door, { target: host }, world.forbidArgv, a => { argv = a; return { status: 0, out: '/synthetic/ended' }; }, null);
      assert.ok(unknown.line.includes('clean=unknown') && !argv.join(' ').includes('--detach'));
      const unknownDoors: string[] = [];
      diskReclaimDoor(root, door, { target: host }, world.forbidArgv, a => { unknownDoors.push(a.join(' ')); return { status: 0, out: '/synthetic/ended' }; }, null);
      assertNoRemovalFlags(unknownDoors, 'board clean=unknown');
      const on = diskReclaimDoor(root, door, { target: host }, world.forbidArgv, a => { argv = a; return { status: 0, out: '' }; }, { ...p, clean_host: 'other, worker' });
      assert.ok(on.ok && argv.join(' ').includes('--detach --allowed-by host-room.yaml#clean_host=worker'));
      const old = diskReclaimDoor(root, door, { target: host }, world.forbidArgv, () => ({ status: 1, out: 'unknown option --allowed-by' }), { ...p, clean: 1 });
      assert.ok(!old.ok && old.line.includes('unknown option'));
      const home = join(root, 'home'), hands = join(home, 'hands'); mkdirSync(hands, { recursive: true });
      const args = { home, root: hands, host, deps: { ...liveHandWtAgeDeps, freeMb: () => 100, busyPaths: () => [] }, source: { openHeads: () => new Set<string>(), cwds: () => [] } };
      for (const options of [{ apply: true }, { last: true, detach: true }]) {
        const errors: string[] = []; const stderr = process.stderr.write;
        process.stderr.write = ((s: string | Uint8Array) => { errors.push(String(s)); return true; }) as typeof stderr;
        try { await handWorktreeAgeGc({ ...options, json: true, hqHost: 'hq' }, args); } finally { process.stderr.write = stderr; }
        assert.ok(errors.join('').includes('--allowed-by')); assert.ok(existsSync(hands));
      }
      for (const refused of ['host-room.yaml#clean=0', 'host-room.yaml#clean=unknown']) {
        for (const options of [{ apply: true }, { last: true, detach: true }]) {
          const errors: string[] = []; const stderr = process.stderr.write;
          process.stderr.write = ((s: string | Uint8Array) => { errors.push(String(s)); return true; }) as typeof stderr;
          try { await handWorktreeAgeGc({ ...options, allowedBy: refused, json: true, hqHost: 'hq' }, args); } finally { process.stderr.write = stderr; }
          assert.ok(errors.join('').includes(refused), `expected refusing value ${refused} in stderr`); assert.ok(existsSync(hands));
        }
      }
      const fleet = join(home, 'fleet-work');
      const ended = join(fleet, 'fc-20261224-1'), busy = join(fleet, 'fc-20261224-2'), unsaved = join(fleet, 'fc-20261224-3');
      for (const dir of [ended, busy, unsaved]) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'goals.json'), '{}'); writeFileSync(join(dir, 'batch.rc'), '0'); }
      const checkout = join(unsaved, 'checkout'); mkdirSync(checkout);
      execFileSync('git', ['init', '-q', checkout]);
      execFileSync('git', ['-C', checkout, '-c', 'user.name=sim', '-c', 'user.email=sim@sim', 'commit', '-q', '--allow-empty', '-m', 'local-only']);
      const start = Date.now() + 10 * 86_400_000, wait = loadHandWtAgePolicy().listedForMin;
      const pass = async (minutes: number, allowed: boolean) => {
        let output = ''; const stdout = process.stdout.write;
        process.stdout.write = ((s: string | Uint8Array) => { output += String(s); return true; }) as typeof stdout;
        try { await handWorktreeAgeGc({ apply: true, ...(allowed ? { allowedBy: 'host-room.yaml#clean=1' } : {}), json: true, hqHost: 'hq', fleetBelowGb: '60' },
          { ...args, deps: { ...args.deps, now: () => new Date(start + minutes * 60_000), busyPaths: () => [join(busy, 'process')] } }); }
        finally { process.stdout.write = stdout; }
        return JSON.parse(output);
      };
      const dry = await pass(0, false); assert.ok(dry.removed.some((x: string) => x.includes(ended)) && existsSync(ended));
      await pass(0, true); assert.ok(existsSync(ended));
      await pass(wait + 1, true); assert.ok(!existsSync(ended) && existsSync(busy) && existsSync(unsaved));
      ctx.recorder.event('clean-switch', { off: calls[0], deputy: true, unknown: true, old: old.line });
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
