// Exercise the real desk dispatcher with synthetic host readings and a file-backed desk.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type RoomHost } from '../../../kit/gate-desk/index.js';
import { laneRoomByHost, loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { LaneHost } from '../../../kit/stage-slots/index.js';
import { liveHostSlots } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  ...{
    title: 'Unread server seats are never called full or free',
  },
  id: 'DESK-NAMES-THE-FULL-SERVER-REST-E1', title: 'Unread server seats are not full or free',
  async run(ctx) {
    try {
      const now = 1700000000000, kinds = loadJobKinds();
      const exercise = (name: string, hosts: RoomHost[], registry: string[], held: number) => {
        const store = fileDeskStore(join(ctx.universeRoot, name), () => now);
        for (let i = 0; i < held; i++) {
          const job = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: `C${i}`, version: 'sim', build: 'sim' } }, now).job;
          store.write({ ...job, status: 'running', host: 'full', startedAt: new Date(now).toISOString() });
        }
        const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'test', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
        const result = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => hosts, registryHosts: () => new Set(registry), launch: () => 1, alive: () => true, kill: () => {} });
        return { why: result.waiting?.find(w => w.key === queued.key)?.why, launched: result.launched };
      };
      const full: RoomHost = { host: 'full', free: 4, slotCap: 4, tags: ['capability:userns'] };
      const missing = exercise('missing', [full], ['full', 'unread'], 4);
      assert.equal(missing.why, 'full: room-0 (available 0, need 1), full busy (4 slots; 4/4 used), unread seats unread, no seat available');
      assert.deepEqual(missing.launched, []);
      const bad = exercise('bad', [{ host: 'unread', free: NaN, slotCap: 4, tags: ['capability:userns'] }], ['unread'], 0);
      assert.equal(bad.why, 'no room hosts, unread seats unread');
      assert.deepEqual(bad.launched, []);
      const free = exercise('free', [{ host: 'free', free: 4, slotCap: 4, tags: ['capability:userns'] }], ['free'], 0);
      assert.deepEqual(free.launched.map(row => row.host), ['free']);
    } catch (error) { return simWorldFailure(String(error), 'unread seats must not be full or free'); }

    const now = 1_700_000_000_000, kinds = loadJobKinds();
    const probe = (mode: 'unread' | 'throw' | 'partial' | 'full') => {
      const store = fileDeskStore(join(ctx.universeRoot, mode), () => now);
      const running = Array.from({ length: mode === 'partial' ? 1 : 4 }, (_, i) => {
        const job = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: `C${i}`, version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...job, status: 'running', host: 'host-a', startedAt: new Date(now).toISOString(), remoteRun: { id: `remote-${i}`, delta: null } });
        return job;
      });
      const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
      const report = dispatchOnce(store, kinds, {
        nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-a', free: 4, slotCap: 4, tags: ['capability:userns'] }],
        registryHosts: () => new Set(['host-a']), launch: () => 1, alive: () => false, kill: () => {}, poll: () => null,
        runStates: () => { if (mode === 'throw') throw new Error('timeout'); return new Map(mode === 'full' ? running.map(j => [j.key, 'running'] as const) : []); },
      });
      return { why: report.waiting?.find(w => w.key === queued.key)?.why, launched: report.launched.length };
    };
    const roomProbe = (mode: 'ledger' | 'nan' | 'throw' | 'unknown' | 'missing' | 'judge') => {
      const store = fileDeskStore(join(ctx.universeRoot, `room-${mode}`), () => now);
      const queued = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'waiting', version: 'sim', build: 'sim' } }, now).job;
      const skipped: Record<string, string> = {};
      const h: LaneHost = { host: 'host-b', ok: true, why: 'ok', capacity: 4, active: 0, ncpu: 8, load1: 0, seatsReadable: false };
      const room = () => {
        if (mode === 'throw') throw new Error('room timeout');
        if (mode === 'ledger') return laneRoomByHost([h], 0.75, 0.9, () => 4, () => undefined, undefined, skipped);
        if (mode === 'missing' || mode === 'judge') return [];
        return [{ host: 'host-b', free: NaN, slotCap: 4, tags: ['capability:userns'] }];
      };
      const remote = mode === 'missing' || mode === 'unknown';
      if (remote) {
        const running = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'running', version: 'sim', build: 'sim' } }, now).job;
        store.write({ ...running, status: 'running', host: 'host-b', startedAt: new Date(now).toISOString(), remoteRun: { id: 'remote', delta: null } });
      }
      const report = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room, unreadRoomHosts: () => Object.keys(skipped), registryHosts: () => new Set(['host-b']), launch: () => 1, alive: () => false, kill: () => {},
        ...(remote ? { poll: () => null, runStates: () => new Map<string, string>([['irrelevant', 'running'], ...store.open().filter(j => j.remoteRun).map(j => [j.key, 'unknown'] as [string, string])]) as never } : {}),
        ...(mode === 'judge' ? { judgeFleet: () => ({ cap: 4, bodies: [{ host: 'host-b', free: NaN, slotCap: 4, tags: ['capability:userns'] }] }) } : {}),
      });
      return { why: report.waiting?.find(w => w.key === queued.key)?.why, launched: report.launched.length };
    };
    const ledgerDir = join(ctx.universeRoot, 'seat-ledger'); mkdirSync(ledgerDir, { recursive: true });
    const missingLedger = join(ledgerDir, 'missing.jsonl');
    const brokenLedger = join(ledgerDir, 'broken.jsonl'); writeFileSync(brokenLedger, 'not-json\n');
    const emptyLedger = join(ledgerDir, 'empty.jsonl'); writeFileSync(emptyLedger, '');
    const ledgers = { missing: liveHostSlots(now, missingLedger).seatsReadable, broken: liveHostSlots(now, brokenLedger).seatsReadable, empty: liveHostSlots(now, emptyLedger).seatsReadable };
    if (ledgers.missing !== false || ledgers.broken !== false || ledgers.empty !== true) return simWorldFailure(`C1 seat ledger: expected missing=false broken=false empty=true, observed ${JSON.stringify(ledgers)}`);
    // «Unread» is said, and never «busy»: what else the line says is the desk's own wording.
    const saysUnread = (why: string | undefined, host: string): boolean => !!why?.includes(`${host} seats unread`) && !why.includes(`${host} busy`);
    const rooms = Object.fromEntries((['ledger', 'nan', 'throw', 'unknown', 'missing', 'judge'] as const).map(mode => [mode, roomProbe(mode)]));
    const unread = probe('unread'), timeout = probe('throw'), partial = probe('partial'), full = probe('full');
    ctx.recorder.event('desk-seats', { unread, timeout, partial, full, rooms });
    for (const [mode, result] of Object.entries(rooms)) if (!saysUnread(result.why, 'host-b') || result.launched !== 0) return simWorldFailure(`C1 ${mode}: expected host-b seats unread and no launch, observed ${JSON.stringify(result)}`);
    if (!saysUnread(unread.why, 'host-a') || unread.launched !== 0) return simWorldFailure(`C1 empty answer: expected host-a seats unread and no launch, observed ${JSON.stringify(unread)}`);
    if (!saysUnread(timeout.why, 'host-a') || timeout.launched !== 0) return simWorldFailure(`C1 timeout: expected host-a seats unread and no launch, observed ${JSON.stringify(timeout)}`);
    if (partial.launched !== 1) return simWorldFailure(`C1 one of four seats unanswered: expected a start on the other seats, observed ${JSON.stringify(partial)}`);
    if ((!full.why?.includes('host-a busy (4 slots)') || full.why.includes('seats unread')) || full.launched !== 0) return simWorldFailure(`E1 measured full: expected host-a busy (4 slots) and no launch, observed ${JSON.stringify(full)}`);
    const store = fileDeskStore(join(ctx.universeRoot, 'recovery'), () => now);
    const active = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'active', version: 'sim', build: 'sim' } }, now).job;
    store.write({ ...active, status: 'running', host: 'host-b', startedAt: new Date(now).toISOString(), remoteRun: { id: 'recover', delta: null } });
    const waiting = submit(store, kinds, { kind: 'e4-evidence', by: 'sim', params: { cell: 'next', version: 'sim', build: 'sim' } }, now).job;
    let readable = false;
    const pass = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq', room: () => [{ host: 'host-b', free: 1, slotCap: 1, tags: ['capability:userns'] }], registryHosts: () => new Set(['host-b']), launch: () => 1, alive: () => false, kill: () => {}, poll: () => null, runStates: () => new Map(readable ? [[active.key, 'ended']] : []) });
    const first = pass(), second = pass(); readable = true; const recovered = pass();
    if (!saysUnread(first.waiting?.find(w => w.key === waiting.key)?.why, 'host-b') || !saysUnread(second.waiting?.find(w => w.key === waiting.key)?.why, 'host-b') || recovered.launched.map(j => j.host).join() !== 'host-b') return simWorldFailure(`C1 recovery: expected two unread waits then one launch on host-b, observed ${JSON.stringify({ first: first.waiting, second: second.waiting, recovered: recovered.launched })}`);
    return { ok: true };
  },
}];
