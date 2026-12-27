// The OP order goes through the actual order and inbox doors into the actual trigger registry.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileLeaseStore, parseLease, serializeLease } from '../../../hq/lease.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadHqReliefPolicy, readHqRelief, runHqLoadRelief } from '../../../kit/host-load-relief/hq.js';
import { readMeasuredCpuHolds } from '../../../kit/host-load-relief/measured-order.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { actOwner } from '../../../msg/order-doors.js';
import { actMeasuredCpu } from '../../../kit/host-load-relief/measured-order.js';
import { loadOrderRoutes, sendOrder, type OrderDoor } from '../../../msg/order-routes.js';
import { gatePost } from '../../../msg/post-gate.js';
import { hqWorld } from '../guardian/HQ-LOAD-WATCH-HEALS.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-DOOR-RUN-DOCTOR-MEASURED-CPU',
  title: 'An OP measured CPU order spaces the dominant trigger and the next tick verifies it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state');
    const t0 = Date.parse('2026-12-27T01:00:00Z');
    setElanousConfigDir(root);
    const measurementRoot = join(ctx.universeRoot, 'pid-measurement');
    const pidTables = ['42 1 00:01.00 python3 /tmp/old.py', '42 1 00:04.00 python3 /tmp/new.py'];
    const rows: string[] = [];
    runHqLoadRelief({ stateRoot: measurementRoot, host: 'hq', nowMs: t0, policy: { ...loadHqReliefPolicy(), sampleCount: 2 } }, {
      load: () => ({ load5: 90, ncpu: 18 }), table: () => pidTables.shift() ?? null, sleep: () => {}, graphOf: () => null, started: () => [],
      organ: { observe: () => null, registry: () => [], kill: () => ({ killed: [], skipped: [] }), card: () => null, record: row => { rows.push(row.action ?? ''); } },
    });
    const origins = readHqRelief(measurementRoot, t0).origins;
    if (JSON.stringify(origins) !== JSON.stringify([{ name: 'new.py', cpuSec: 4, starts: 1 }]) || rows.includes('observe-failed'))
      return simWorldFailure('replaced PID measured incorrectly', JSON.stringify(origins));
    // The fake arbiter is the real lease-store format and fake ssh is the external promotion door.
    // Verify the fake transport records an attempt before checking that the act makes none.
    const home = join(ctx.universeRoot, 'home'), bin = join(ctx.universeRoot, 'bin');
    mkdirSync(home, { recursive: true }); mkdirSync(bin, { recursive: true });
    const trace = join(ctx.universeRoot, 'ssh-attempts');
    writeFileSync(trace, '');
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(trace)}\nexit 1\n`, { mode: 0o700 });
    const oldPath = process.env.PATH, oldHome = process.env.HOME;
    const leaseStore = fileLeaseStore(join(home, '.elanous-hq', 'lease.json'), () => t0 / 1000);
    const originalLease = serializeLease({ holder: 'primary', generation: 7, acquiredAt: t0 / 1000, renewedAt: t0 / 1000, ttlSeconds: 1500 });
    if (!leaseStore.cas(null, originalLease)) throw new Error('fake arbiter did not initialize');
    const world = hqWorld(root, () => 90);
    world.register('green-command');
    const store = new MsgStore(join(root, 'msg.db'));
    try {
      process.env.PATH = `${bin}:${oldPath ?? ''}`; process.env.HOME = home;
      const control = spawnSync('ssh', ['standby', 'promote'], { encoding: 'utf8' });
      if (control.status !== 1 || readFileSync(trace, 'utf8') !== 'standby promote\n') throw new Error('fake promotion transport is not observable');
      writeFileSync(trace, '');
      const route = loadOrderRoutes().symptoms['measured-cpu'];
      if (route?.act !== 'measured-cpu-space' || actOwner('measured-cpu-space') !== 'RUN-DOCTOR')
        return simWorldFailure('measured-cpu route or owner missing', JSON.stringify(route));
      await world.step(false); // A real start gives the next registry tick a previous launch to check.
      if (world.count('green-command', 0, 5) !== 1) return simWorldFailure('initial trigger start missing', JSON.stringify(world.starts));
      const tables = [1, 5].map(n => `10 1 00:01.00 bun /x/bin/elanous.mjs loop trigger run-launch 0a1b2c3d-0000\n11 10 00:0${n}.00 bun /x/work.ts`);
      runHqLoadRelief({ stateRoot: root, host: 'hq', nowMs: t0 + 60_000, policy: { ...loadHqReliefPolicy(), sampleCount: 2 } }, {
        load: () => ({ load5: 90, ncpu: 18 }), table: () => tables.shift() ?? null, sleep: () => {}, graphOf: () => 'green-command', started: () => [],
        organ: { observe: () => null, registry: () => [], kill: () => ({ killed: [], skipped: [] }), card: () => null, record: () => {} },
      });
      const door: OrderDoor = argv => {
        if (argv[0] === 'release') return { rc: 1, out: 'unexpected cell' };
        const at = (flag: string) => argv[argv.indexOf(flag) + 1] ?? '';
        const refs = argv.flatMap((a, i) => argv[i - 1] === '--ref' ? [a] : []);
        const envelope = { from: at('--from'), to: at('--to'), kind: at('--kind'), intent: 'request' as const, body: at('--body'), refs };
        const gate = gatePost({ envelope, entrance: 'cli' }, { divertedRoot: '/dev/null', isOrgan: () => true, pendingPassive: () => 0, turnsLastHour: () => 0, append: () => undefined, log: () => undefined } as unknown as Parameters<typeof gatePost>[1]);
        if (gate.action === 'refuse') return { rc: 2, out: `msg: ${gate.error}` };
        store.post(envelope); return { rc: 0, out: 'posted' };
      };
      const sent = sendOrder(door, ['msg', 'post', '--from', 'OP', '--to', 'RUN-DOCTOR', '--kind', 'request', '--body', 'HQ measured CPU: space the dominant trigger'], 'measured-cpu');
      if (sent.rc !== 0 || sent.routed?.act !== 'measured-cpu-space' || sent.routed.to !== 'RUN-DOCTOR')
        return simWorldFailure('order did not invoke configured route', JSON.stringify(sent));
      const inbox = await liveOwnInboxPass('run-doctor', { stateRoot: root, now: new Date(t0 + 60_000), fallback: { address: 'RUN-DOCTOR', l0: 'OP' }, answerOnly: true,
        openStore: () => ({ store, close() {} }), voice: async () => { throw Error('voice must not execute the act'); } });
      const holds = readMeasuredCpuHolds(root, t0 + 60_000);
      if (inbox?.answered !== 1 || holds.length !== 1 || holds[0]?.graph !== 'green-command' || holds[0]?.verified_at !== null)
        return simWorldFailure('configured act did not create an unverified hold', JSON.stringify({ inbox, holds }));
      await world.step(false);
      const verified = readMeasuredCpuHolds(root, t0 + 5 * 60_000);
      if (world.count('green-command', 5, 10) !== 0 || world.count('cos-capacity', 5, 10) !== 1)
        return simWorldFailure('next tick did not space green-command while leaving the supervisor running', JSON.stringify(world.starts));
      if (verified.length !== 1 || verified[0]?.verified_at !== t0 + 5 * 60_000)
        return simWorldFailure('next tick did not verify the applied hold', JSON.stringify(verified));
      // Retry the real act with the same mail identity: it must not add a second hold.
      if (!actMeasuredCpu(root, t0 + 60_000, holds[0]!.order_id).ok || readMeasuredCpuHolds(root, t0 + 60_000).length !== 1)
        return simWorldFailure('repeated order was not idempotent', 'expected one hold');
      if (actMeasuredCpu(root, t0 + 86_400_000, 999999).ok)
        return simWorldFailure('expired CPU observation was accepted', 'expected refusal');
      const unreadableRoot = join(ctx.universeRoot, 'not-a-directory');
      writeFileSync(unreadableRoot, 'file');
      let unreadableThrew = false;
      try { readMeasuredCpuHolds(unreadableRoot, t0); } catch { unreadableThrew = true; }
      if (!unreadableThrew) return simWorldFailure('unreadable hold ledger was treated as empty', 'expected an error');
      // A broken ledger must not stop independent triggers in the actual tick.
      const brokenRoot = join(ctx.universeRoot, 'broken-state');
      const brokenWorld = hqWorld(brokenRoot, () => 90);
      try {
        const badDb = join(brokenRoot, 'loop-agents', 'guardian', 'measured-cpu-orders.db');
        mkdirSync(join(brokenRoot, 'loop-agents', 'guardian'), { recursive: true });
        writeFileSync(badDb, 'not a sqlite database');
        await brokenWorld.step(false);
        if (brokenWorld.count('cos-capacity', 0, 5) !== 1)
          return simWorldFailure('broken ledger stopped another trigger', JSON.stringify(brokenWorld.starts));
      } finally { brokenWorld.db.close(); }
      const lease = leaseStore.read().raw;
      if (lease !== originalLease || parseLease(lease)?.holder !== 'primary' || parseLease(lease)?.generation !== 7 || readFileSync(trace, 'utf8') !== '')
        return simWorldFailure('measured CPU action attempted standby promotion', JSON.stringify({ lease, ssh: readFileSync(trace, 'utf8') }));
      ctx.recorder.event('measured-cpu-order', { routed: sent.routed, held: 'green-command', verifiedAt: verified[0]?.verified_at, standbyPromotionAttempts: 0 });
      return { ok: true };
    } finally {
      store.close(); world.db.close();
      if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
    }
  },
}];
