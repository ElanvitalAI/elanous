// DISK-LADDER-ONE-TABLE · test universe, synthetic servers and folders: the real tick, clean-up pass and machine plan.
// S: 12-23 14:02 six fixed servers of 250 GB had 20 to 30 GB free and refused new work. HEAL had known since 09:07.
// Q: the clean-up waited for 20 GB, under the line that stops work, and the growth read a number of its own. Do they now read one table?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRoomPolicy, roomList, roomTick } from '../../../guardian/host-room.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { diskPlan } from '../../../res-graphs/machine-lifecycle.js';
import { readResourceLedger, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const GB = 2 ** 20; // not-policy: KB in a GB
const NOW = Date.parse('2026-12-23T05:02:00Z'), HOUR = 3_600_000; // not-policy: the scene's clock

/** One server's folder pass, with finished folders of different ages and one still at work. */
function pass(home: string, freeGb: number, belowGb?: number) {
  const fleet = join(home, 'fleet-work'), root = join(home, 'hands'); mkdirSync(root, { recursive: true });
  for (const [name, hours, done] of [['fc-old', 9, true], ['fc-just', 1, true], ['fc-busy', 9, false]] as const) {
    const dir = join(fleet, name), files = [join(dir, 'goals.json'), ...(done ? [join(dir, 'batch.rc')] : [])]; mkdirSync(dir, { recursive: true });
    for (const f of files) writeFileSync(f, '{}');
    for (const f of [...files, dir]) utimesSync(f, new Date(NOW - hours * HOUR), new Date(NOW - hours * HOUR));
  }
  const cache = join(home, '.cache/elanous-tsc-dts'); mkdirSync(cache, { recursive: true });
  runHandWtAge({ root, homeDir: home, apply: true, policy: loadHandWtAgePolicy(), ...(belowGb ? { fleetBelowMb: belowGb * 1024 } : {}) }, {
    now: () => new Date(NOW), freeMb: () => freeGb * 1024, busyPaths: () => [], git: () => ({ status: 0, stdout: '' }),
    removeDir: path => { rmSync(path, { recursive: true, force: true }); return true; } });
  return [...['fc-old', 'fc-just', 'fc-busy'].filter(n => existsSync(join(fleet, n))), ...(existsSync(cache) ? ['cache'] : [])];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-DISK-LADDER-ONE-TABLE-PROOF', title: 'One table says when a server is cleaned, spared and given a larger disk',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'ladder'), ledger = join(root, 'events.jsonl'); mkdirSync(root, { recursive: true });
      const free: Record<string, number> = { 'sim-a': 30, 'sim-b': 28, 'sim-c': 29, 'sim-d': 22, 'sim-e': 26, 'sim-f': 24, 'sim-ok': 117 };
      recordWorldEventsWith(ledger, () => Object.keys(free).map(host => ({ event: 'world-actor' as const, at: new Date(NOW).toISOString(), by: 'sim',
        actor: { id: `host:${host}`, kind: 'host' as const, mode: 'owner' as const, host, meta: { health: 'healthy', paid: true, paidApproved: true, ncpu: 16, tags: ['role:gate', 'cloud:aws'] } } })));
      const hosts = resolveFacts({ actors: foldWorld(readResourceLedger(ledger), new Date(NOW)).actors, now: new Date(NOW), ledger: null, policy: null }).hosts;
      const started = async (clean_host: string, clean: 0 | 1 = 0) => { const asked: [string, string][] = [];
        await roomTick(join(root, `heal-${clean}${clean_host}`), { hosts, ledger, now: () => new Date(NOW), policy: { ...loadRoomPolicy(), clean, clean_host }, hqHost: 'sim-hq', ssh: async (host, script) => {
          if (script.includes('workspace gc')) { asked.push([host, script]); return { status: 0, stdout: JSON.stringify({ schema: 'hand-wt-age-answer/1', last: null }), stderr: '', startMs: NOW, endMs: NOW }; }
          return { status: 0, stdout: `FREE ${free[host]! * GB}\nAVAIL ${40 * GB}\nTOTAL ${242 * GB}\nRAM ${64 * GB}\nSWAP 0\n`, stderr: '', startMs: NOW, endMs: NOW }; } });
        return asked; };

      // C1 the shipped state starts nothing · one named server starts there only · all of them, never the one with room
      const off = await started(''), one = await started('sim-d'), all = await started('', 1);
      ctx.recorder.event('ladder.start', { off: off.length, one: one.map(a => a[0]), all: all.map(a => a[0]).sort() });
      assert.deepEqual([off, one.map(a => a[0]), all.map(a => a[0]).sort()], [[], ['sim-d'], ['sim-a', 'sim-b', 'sim-c', 'sim-d', 'sim-e', 'sim-f']]);
      // the pass is started and collected, not waited for, and it is told the server's own line with the margin the hold ends at
      const below = Number(/--last --detach --allowed-by \S+ --hq-host sim-hq --fleet-below-gb (\d+)/u.exec(one[0]![1])?.[1]), p = loadRoomPolicy();
      assert.equal(below, Math.ceil(p.classes.fixed.act_gb * p.release_ratio));
      assert.deepEqual(await started('sim-ok'), []);

      // E1 while the installs change one server at a time, an older one refuses the new argument: its list, which only reads, still comes
      const older = join(root, 'heal-older'); mkdirSync(older, { recursive: true });
      const deps = { hosts: hosts.filter(h => h.host === 'sim-a'), ledger, now: () => new Date(NOW), policy: loadRoomPolicy(), hqHost: 'sim-hq', ssh: async (_host: string, script: string) => {
        const out = script.includes('--fleet-below-gb') ? { status: 1, stdout: "error: unknown option '--fleet-below-gb'" }
          : { status: 0, stdout: script.includes('workspace gc') ? JSON.stringify({ schema: 'hand-wt-age-receipt/1', removed: ['/fleet-work/fc-1'], freedBytes: 0 }) : `FREE ${30 * GB}\nAVAIL ${40 * GB}\nTOTAL ${242 * GB}\nRAM ${64 * GB}\nSWAP 0\n` };
        return { ...out, stderr: '', startMs: NOW, endMs: NOW }; } };
      await roomTick(older, deps); const listed = await roomList(older, deps);
      const seen = JSON.parse(readFileSync(join(older, 'loop-agents/heal/room.json'), 'utf8')).hosts['sim-a'].pass;
      ctx.recorder.event('ladder.older-install', { listed, removed: seen.removed });
      assert.deepEqual([listed, seen.removed], [{ outcome: 'ok', listed: 'sim-a' }, ['/fleet-work/fc-1']]);

      // C2 the same folders on a server with 22 GB free: nothing went before, now the finished and quiet one does
      const before = pass(join(root, 'before'), 22), now = pass(join(root, 'now'), 22, below), room = pass(join(root, 'room'), 117, below), full = pass(join(root, 'full'), 5, below);
      ctx.recorder.event('ladder.folders', { before, now, room, full });
      assert.deepEqual([before, now, room, full], [['fc-old', 'fc-just', 'fc-busy', 'cache'], ['fc-just', 'fc-busy', 'cache'], ['fc-old', 'fc-just', 'fc-busy', 'cache'], ['fc-busy']]);

      // C3 the disk grows under the line where heavy work stops, 38 GB included (it was 35), and no second number is left
      const ready = { measuredAt: new Date(NOW).toISOString(), diskPercent: 50, outcome: 'ready' }, low = (gb: number, preemptible = false) => diskPlan(root, { diskFreeMb: gb * 1024, preemptible }, ready).low;
      const grow = [low(38), low(41), low(10, true)];
      ctx.recorder.event('ladder.grow', { grow });
      assert.deepEqual(grow, [true, false, false]);
      assert.throws(() => opsNumber('machine-lifecycle.yaml#disk_grow_free_gb', root), /Unknown numeric ops key/u);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
