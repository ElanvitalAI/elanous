// OLD-SCREENS-ON-NAMED-MACS · test universe: the real command with its real list and receipt, and the real room pass of HQ.
// S: 01-01 our Macs kept 254, 201 and 395 old web builds, and an install packed them all. C: the one cleaner ran on rented servers only.
// Q: does it remove on a Mac only where the value names it, and there only what an earlier pass listed?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { roomTick } from '../../../guardian/host-room.js';
import { loadRoomPolicy } from '../../../guardian/host-room-table.js';
import { loadPageBuildPolicy } from '../../../kit/reap/page-builds.js';
import { oldScreensYes, pageBuildsCommand } from '../../../kit/reap/page-builds-door.js';
import type { SimWorldScenario } from '../types.js';

const HOUR = 3_600_000; // not-policy: an hour in ms

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OLD-SCREENS-ON-NAMED-MACS', title: 'Old web builds go on a Mac only where the value names it, and only what an earlier pass listed',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mac'), home = join(root, 'home'), state = join(root, 'state'), now = Date.parse('2027-01-01T00:00:00Z');
    const app = join(home, 'web/apps/pwa'), store = join(app, '.pwa-generations'), out = join(app, 'out');
    const name = (h: number) => `${now - h * HOUR}-0000${String(h * 10).padStart(4, '0')}-1111-4222-8333-444444444444`;
    const hours = [1, 2, 3, 4, 5, 23.5, 30, 40, 50, 60, 70];
    for (const h of hours) { const dir = join(store, name(h)); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'index.html'), 'x'); const t = new Date(now - h * HOUR); utimesSync(dir, t, t); }
    writeFileSync(join(home, 'web/.git'), 'gitdir: elsewhere');
    const serve = (h: number) => { rmSync(out, { force: true }); symlinkSync(join('.pwa-generations', name(h)), out, 'dir'); };
    const left = () => { const there = readdirSync(store); return hours.filter(h => there.includes(name(h))); };
    serve(1);
    const policy = { ...loadPageBuildPolicy(), roots: [home] }, started: string[][] = [], yes = oldScreensYes('m1');
    const command = async (o: Parameters<typeof pageBuildsCommand>[0], minutes = 0, inUse = () => `cwd=/x/${name(60)}`) => {
      const write = process.stdout.write, code = process.exitCode, said: string[] = [];
      process.stdout.write = ((s: string) => { said.push(s); return true; }) as never;
      try { await pageBuildsCommand(o, { stateRoot: state, policy, start: args => { started.push(args); return true; }, deps: { now: () => now + minutes * HOUR / 60, uid: process.getuid!(), inUse } }); }
      finally { process.stdout.write = write; process.exitCode = code; }
      return JSON.parse(said.at(-1)!) as { named: boolean; removed: string[]; kept: Record<string, number>; started?: boolean; last?: { removed: number } | null };
    };

    // Not named: the list, however it is asked. Nothing is removed and nothing is written, so no hour starts.
    for (const allowedBy of [undefined, 'host-room.yaml#clean=1', 'host-room.yaml#old_screens_host=']) for (const minutes of [0, 90]) {
      const r = await command({ apply: true, allowedBy }, minutes);
      assert.deepEqual([r.named, r.removed.length > 0, left(), existsSync(join(state, 'loops'))], [false, true, hours, false], `${allowedBy}: only the list`);
    }
    assert.equal((await command({ last: true, detach: true })).started, false, 'nobody starts a pass on a Mac that is not named');

    // Named: the first pass lists 30, 40, 50 and 70 (60 is in use). Then 40 begins to be served, and 23.5 grows a day old without having been listed.
    const first = await command({ apply: true, allowedBy: yes });
    assert.deepEqual([first.named, first.removed, first.kept['not listed before'], left()], [true, [], 4, hours]);
    serve(40);
    // 50 begins to be served while the second pass reads the processes; 40 was the served one until then.
    const second = await command({ apply: true, allowedBy: yes }, 61, () => { serve(50); return `cwd=/x/${name(60)}`; });
    assert.deepEqual([second.removed.length, left()], [2, [1, 2, 3, 4, 5, 23.5, 40, 50, 60]], 'what was listed goes; served, in use, not listed, newest and young stay');
    assert.deepEqual([(await command({ last: true, detach: true, allowedBy: yes })).last?.removed, started], [2, [['hand', 'workspace', 'gc', '--page-builds', '--apply', '--allowed-by', yes, '--json']]]);

    // HQ asks only the machines of our own that the value names. The shipped value names none, and `clean` and `*` change nothing.
    const shipped = loadRoomPolicy(state), at = new Date();
    const fact = (host: string, more: object) => ({ host, hq: false, paid: false, roles: ['hand'], tags: ['billing:owned'], state: 'active', health: 'healthy', ...more }) as never;
    const asked = async (value: object, dir: string) => { const got: string[] = [];
      await roomTick(join(root, dir), { hosts: [fact('m1', {}), fact('m2', { roles: [] }), fact('hq1', { hq: true }), fact('r1', { paid: true, tags: ['cloud:aws', 'billing:ondemand'] })], now: () => at, policy: { ...shipped, ...value }, ledger: join(root, dir, 'world.jsonl'),
        ssh: async (host, script) => { const mine = script.includes('--page-builds'); if (mine) got.push(`${host} ${/--allowed-by (\S+)/u.exec(script)?.[1]}`);
          return { status: 0, stdout: mine ? '{"schema":"page-builds-answer/1","running":false,"started":true,"last":null}' : 'FREE 400000000\nTOTAL 500000000\nRAM 64000000\nSWAP 8000000\nAVAIL 50000000\n', stderr: '', startMs: 0, endMs: 1 }; } });
      return got.sort(); };
    assert.equal(shipped.old_screens_host, '');
    assert.deepEqual([await asked({}, 'a'), await asked({ clean: 1 }, 'b'), await asked({ old_screens_host: '*' }, 'c')], [[], [], []]);
    assert.deepEqual(await asked({ old_screens_host: 'm2, hq1,r1' }, 'd'), ['hq1', 'm2'].map(h => `${h} ${oldScreensYes(h)}`), 'the named ones, HQ too, and no rented server');
    ctx.recorder.event('old.screens', { named: second.removed.length, unnamed: 0 });
    return { ok: true };
  },
}];
