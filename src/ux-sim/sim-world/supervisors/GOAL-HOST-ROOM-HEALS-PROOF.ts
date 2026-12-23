// HOST-ROOM-HEALS · test universe, synthetic hosts and readings: the real tick, inbox, world ledger, mail and work-routing door.
// S: 12-23 04:36 a local server had 175 GB free of 1.8 TB and 48 GB of swap in use. Nobody took it in: disk had three separate lines,
//    swap none, and a person was asked to close the server by hand.
// Q: is it taken in once, spared new work only while it must be, judged again every pass and given its work back, with nothing deleted?
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRoomPolicy, roomList, roomTick, ROOM_BY, type RoomDeps } from '../../../guardian/host-room.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility, type RoutePurpose } from '../../../kit/resource-facts/route.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GB = 2 ** 20; // not-policy: KB in a GB
type Reading = { free: number; total?: number; swap?: number; avail?: number } | null;
const text = (r: NonNullable<Reading>) => `FREE ${r.free * GB}\nAVAIL ${(r.avail ?? 40) * GB}\nTOTAL ${(r.total ?? 1800) * GB}\nRAM ${64 * GB}\nSWAP ${(r.swap ?? 0) * GB}\nOLD /var/tmp/elanous-gate-remote-a\nBIG 9.2 GB bun\n`;

function world(root: string, paid = false, tags: string[] = []) {
  mkdirSync(root, { recursive: true });
  const ledger = join(root, 'events.jsonl'); let now = Date.parse('2026-12-22T19:36:00Z');
  recordWorldEventsWith(ledger, () => ['sim-a', 'sim-b'].map(host => ({ event: 'world-actor' as const, at: new Date(now).toISOString(), by: 'sim',
    actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, meta: { health: 'healthy', paid, paidApproved: true, ncpu: 18, tags: ['role:hand', 'role:gate', 'role:review', ...tags] } } })));
  const facts = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), new Date(now)).actors, now: new Date(now), ledger: null, policy: null }).hosts;
  const asked: string[] = [];
  return { root, asked, facts,
    async pass(minutes: number, a: Reading, b: Reading = { free: 900 }, clean: 0 | 1 = 0, list?: (host: string) => Promise<never>) {
      now += minutes * 60_000; // not-policy: minutes
      const deps: RoomDeps = { hosts: facts(), ledger, now: () => new Date(now), policy: { ...loadRoomPolicy(), clean }, hqHost: 'sim-hq', ssh: async (host, script) => {
        asked.push(script);
        if (list && script.includes('workspace gc')) return list(host);
        if (script.includes('workspace gc')) { const last = { schema: 'hand-wt-age-receipt/1', at: '2026-12-22T15:00:00.000Z', removed: ['/fleet-work/fc-1/tree'], freedBytes: 0 };
          return { status: 0, stdout: JSON.stringify(script.includes('--detach') ? { schema: 'hand-wt-age-answer/1', last } : last), stderr: '', startMs: now, endMs: now }; } const r = host === 'sim-a' ? a : b;
        return { status: r ? 0 : 255, stdout: r ? text(r) : '', stderr: '', startMs: now, endMs: now }; } };
      const r = await roomTick(root, deps); // the two steps of a run, in its order
      if (r.outcome === 'ok') await roomList(root, deps);
      return r;
    },
    takes: (purpose: RoutePurpose, host = 'sim-a') => { const a = eligibility(facts().find(f => f.host === host)!, purpose, undefined, { policy: null, done: null } as never, now);
      if (!a.ok && !a.why.startsWith('short of room')) throw Error(`${host} refuses ${purpose} for another reason: ${a.why}`); return a.ok; },
    mail: () => { const m = openMsgStore(join(root, 'msg/messages.db')); try { return m.list('OP', 0, 50).map(x => x.body).join('\n'); } finally { m.close(); } },
    cases: () => failures(root).filter(f => f.by === ROOM_BY),
    mails: () => { const m = openMsgStore(join(root, 'msg/messages.db')); try { return m.list('OP', 0, 50).length; } finally { m.close(); } } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-ROOM-HEALS-PROOF', title: 'A server short of room is taken in, spared new work, and brought back without a person',
  async run(ctx) {
    try {
      // C1 the real reading: a case and a list, and it still takes work
      const w = world(join(ctx.universeRoot, 'disk'));
      await w.pass(5, { free: 175 });
      assert.deepEqual([w.cases().length, w.cases()[0]!.ref, w.takes('pregate')], [1, 'sim-a', true]);
      assert.deepEqual(JSON.parse(readFileSync(join(w.root, 'loop-agents/heal/room.json'), 'utf8')).hosts['sim-a'].reading.leftovers, ['/var/tmp/elanous-gate-remote-a']);
      const gc = (x: typeof w) => x.asked.filter(c => c.includes('workspace gc'));
      assert.deepEqual([gc(w).length, gc(w)[0]!.includes('--detach'), gc(w)[0]!.includes('--apply')], [1, false, false]);
      // C2 it keeps falling: disk-heavy work goes to the neighbour, reviews stay; lower still, nothing new
      await w.pass(5, { free: 90 });
      const less = { pregate: w.takes('pregate'), review: w.takes('review'), neighbour: w.takes('pregate', 'sim-b') };
      await w.pass(5, { free: 45 });
      const stop = { pregate: w.takes('pregate'), review: w.takes('review') };
      ctx.recorder.event('room.stages', { less, stop, cases: w.cases().length });
      assert.deepEqual([less, stop, w.cases().length], [{ pregate: false, review: true, neighbour: true }, { pregate: false, review: false }, 1]);
      // C3 the list did not help within its time: one request to a person, once
      await w.pass(20, { free: 45 }); await w.pass(5, { free: 45 });
      assert.equal(w.mails(), 1);
      // C4 just over the line is not back yet; well over it is, and the case closes with the measurement
      await w.pass(5, { free: 205 });
      assert.deepEqual([w.takes('pregate'), w.cases()[0]!.closed === undefined], [true, true]);
      await w.pass(5, { free: 260 });
      ctx.recorder.event('room.back', { closed: w.cases()[0]!.proof });
      assert.ok(w.cases()[0]!.closed !== undefined && w.takes('pregate') && w.takes('review'));
      assert.ok(w.asked.every(s => !/\brm\b|-delete|\bkill\b/u.test(s)));

      // E1 swap: full swap alone is a case; with memory short too, new heavy work goes elsewhere, and comes back
      const s = world(join(ctx.universeRoot, 'swap'));
      await s.pass(5, { free: 900, swap: 48, avail: 24 });
      const swapOnly = s.takes('ta-launch');
      await s.pass(5, { free: 900, swap: 48, avail: 9 });
      const both = s.takes('ta-launch');
      await s.pass(5, { free: 900, swap: 10, avail: 40 });
      ctx.recorder.event('room.swap', { swapOnly, both, back: s.takes('ta-launch') });
      assert.deepEqual([swapOnly, both, s.takes('ta-launch'), s.cases()[0]!.closed !== undefined], [true, false, true, true]);

      // E2 no answer is not «fine»: the case stays open, the hold is not renewed, and it ends by itself
      const u = world(join(ctx.universeRoot, 'silent'), true);
      await u.pass(5, { free: 31, total: 242 });
      const held = !u.takes('pregate');
      await u.pass(10, null);
      const still = !u.takes('pregate');
      await u.pass(60, null);
      ctx.recorder.event('room.silent', { held, still, ended: u.takes('pregate') });
      assert.deepEqual([held, still, u.takes('pregate'), u.cases()[0]!.closed === undefined], [true, true, true, true]);

      // E4 the switch is on: the finished-folder pass starts on the short server only, every pass, and never on the healthy one
      const k = world(join(ctx.universeRoot, 'clean'), true);
      await k.pass(5, { free: 35, total: 242 }, { free: 200, total: 242 }, 1); await k.pass(5, { free: 35, total: 242 }, { free: 200, total: 242 }, 1);
      ctx.recorder.event('room.clean', { doors: gc(k).length, listed: gc(w).length });
      assert.deepEqual([gc(k).length, gc(k).every(c => c.includes('--last --detach --hq-host sim-hq'))], [2, true]);
      assert.equal(gc(w).length, 1);

      // E3 a small disk is judged by its share; nobody answering at all is a failed pass, with its reason
      const small = world(join(ctx.universeRoot, 'small'), true);
      assert.deepEqual((await small.pass(5, { free: 50, total: 60 })).short, []);
      // the lines for less and stop do not shrink with the disk: 35, 25 and 14 GB free of 60
      const steps: unknown[] = [];
      for (const free of [35, 25, 14]) steps.push([(await small.pass(5, { free, total: 60 })).short, small.takes('pregate'), small.takes('review')]);
      ctx.recorder.event('room.small', { steps });
      assert.deepEqual(steps, [[['sim-a:less'], false, true], [['sim-a:stop'], false, false], [['sim-a:stop'], false, false]]);

      // E5 the mail after a clean-up says what its receipt shows, not that nothing was deleted
      //    12-23 18:37: the numbers were of an earlier run, read as the new one's, and the clean-up was switched off for it. They carry their own time.
      await k.pass(30, { free: 35, total: 242 }, { free: 200, total: 242 }, 1);
      ctx.recorder.event('room.mail', { off: w.mail(), on: k.mail() });
      assert.ok(w.mail().includes('Nothing was deleted.') && !k.mail().includes('Nothing was deleted') && k.mail().includes('clean-up there (2026-12-22T15:00:00.000Z) removed 1 work folders'));

      // E7 12-23 09:17: three cloud servers marked as our own were held to the line of a local Mac, and 177 landing checks waited. A cloud
      //    server is one however it is billed: 74 and 54 GB are enough, 36 is not. A machine that says nothing of a cloud keeps the higher line.
      const rooms = async (dir: string, tags: string[]) => { const x = world(join(ctx.universeRoot, dir), false, tags), took: boolean[] = [];
        for (const free of [74, 54, 36]) { await x.pass(5, { free, total: 242 }); took.push(x.takes('pregate')); } return took; };
      const owned = await rooms('owned', ['billing:owned', 'cloud:aws']), desk = await rooms('desk', ['billing:owned']);
      ctx.recorder.event('room.owned-cloud', { owned, desk });
      assert.deepEqual([owned, desk], [[true, true, false], [false, false, false]]);

      // E8 12-23 09:58 and 10:12: the list on one server outlived the step, twice in a row. The step is stopped in the middle of the list:
      //    the readings and holds of this pass are already kept, and the next pass lists the other server, not the same one again.
      const cut = world(join(ctx.universeRoot, 'cut'), true), turns: string[] = [];
      const stopped = async (minutes: number) => { let listing = () => {}; const began = new Promise<void>(r => { listing = r; });
        void cut.pass(minutes, { free: 35, total: 242 }, { free: 35, total: 242 }, 0, h => { turns.push(h); listing(); return new Promise<never>(() => {}); }); await began;
        return [Object.keys(JSON.parse(readFileSync(join(cut.root, 'loop-agents/heal/room.json'), 'utf8')).hosts), cut.takes('pregate'), cut.takes('pregate', 'sim-b')]; };
      const kept = [await stopped(5), await stopped(5)];
      ctx.recorder.event('room.cut', { kept, turns });
      assert.deepEqual([kept, turns], [[[['sim-a', 'sim-b'], false, false], [['sim-a', 'sim-b'], false, false]], ['sim-a', 'sim-b']]);

      //    A server that has a result from before keeps it with its own time when its next list is cut.
      const low = { free: 35, total: 242 }, pass = () => JSON.parse(readFileSync(join(cut.root, 'loop-agents/heal/room.json'), 'utf8')).hosts['sim-a'].pass;
      await cut.pass(600, low, low); const had = pass(); await cut.pass(5, low, low); await stopped(600);
      ctx.recorder.event('room.kept-time', { had, turns });
      assert.deepEqual([pass(), had.removed, turns.at(-1)], [had, ['/fleet-work/fc-1/tree'], 'sim-a']);

      // E6 macOS prints swap in the unit it likes
      //    the whole reading runs in a shell, as on a Mac: only `sysctl`, `df` and the memory file are stand-ins; its text goes to the case
      const mac = join(ctx.universeRoot, 'mac'), bin = join(mac, 'bin'); mkdirSync(bin, { recursive: true });
      const tool = (name: string, body: string) => writeFileSync(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
      const swaps: unknown[] = [];
      for (const [i, used] of ['48.00G', '49152.00M', '512.00K', '7.00Q'].entries()) {
        tool('sysctl', `case "$*" in *swapusage*) echo "total = 64.00G  used = ${used}  free = 1.00M  (encrypted)";; *memsize*) echo ${64 * 2 ** 30};; *) echo 4096;; esac`);
        tool('df', `printf 'Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/disk1 ${1800 * GB} 1 ${900 * GB} 50%% /\\n'`);
        tool('vm_stat', `printf 'Mach Virtual Memory Statistics: (page size of 4096 bytes)\\nPages free: 2000000.\\nPages inactive: 1000000.\\nPages speculative: 0.\\nPages purgeable: 0.\\n'`);
        const dir = join(mac, String(i)), one = { ...small.facts()[0]!, host: 'sim-mac' };
        const answer = await roomTick(dir, { hosts: [one], now: () => new Date('2026-12-22T21:36:00Z'), policy: { ...loadRoomPolicy(), clean: 0 }, hqHost: 'sim-hq', ssh: async (_, script) => {
          if (script.includes('workspace gc')) return { status: 0, stdout: '{"removed":[],"freedBytes":0}', stderr: '', startMs: 0, endMs: 0 };
          const r = spawnSync('sh', ['-c', script.replaceAll('/proc/meminfo', join(mac, 'none'))], { encoding: 'utf8', env: { ...process.env, PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', HOME: mac } });
          return { status: r.status, stdout: r.stdout, stderr: r.stderr, startMs: 0, endMs: 0 }; } }); const seen = JSON.parse(readFileSync(join(dir, 'loop-agents/heal/room.json'), 'utf8')).hosts['sim-mac'];
        swaps.push(seen ? [seen.stage, Math.round(seen.reading.swapGb)] : answer.outcome === 'fail' ? 'unmeasured' : 'ok');
      }
      ctx.recorder.event('room.mac', { swaps });
      assert.deepEqual(swaps, [['less', 48], ['less', 48], 'ok', 'unmeasured']);
      const none = await small.pass(5, null, null);
      assert.deepEqual([none.outcome, none.why], ['fail', 'no working host answered the room check']);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
  },
}];
