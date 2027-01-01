// A fresh desk process must pay for the full fold only on a cache miss. Observe each read
// during liveScaleTick, since a later lane's memory hit hides the first read in lastRoomViewRead.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveScaleTick, readTickProgress } from '../../../kit/gate-desk/live.js';
import * as ledger from '../../../resource-ledger/resource-ledger.js';
import * as view from '../../../resource-ledger/room-view.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const hosts = ['room-a', 'room-b', 'room-c'];
const line = (row: ledger.ResourceLedgerEvent) => JSON.stringify(row) + '\n';
function open(host: string, requestId: string, at: string) {
  const request = { requestId, host, kind: 'host' as const, runId: requestId, consumer: 'pregate', purpose: 'gate', ttlMs: 3600000 };
  return line({ event: 'lease.requested', at, requestId, request }) +
    line({ event: 'lease.granted', at, leaseId: 'slot:host:' + requestId, ...request, expiresAt: new Date(Date.parse(at) + request.ttlMs).toISOString() });
}

if (import.meta.main) {
  const root = process.argv[2]!;
  setElanousConfigDir(root, 'programmatic');
  const path = process.env.RESOURCE_FACTS_LEDGER = ledger.resourceLedgerPath(root);
  process.env.RESOURCE_FACTS_POLICY = join(root, 'policy.json');
  const { spyOn } = await import('bun:test');
  const reads: view.RoomViewRead[] = [];
  const read = view.readRoomLedgerView;
  spyOn(view, 'readRoomLedgerView').mockImplementation(p => {
    const result = read(p);
    reads.push(view.lastRoomViewRead()!);
    return result;
  });
  const shared = spyOn(ledger, 'readResourceLedgerShared');
  const full = spyOn(ledger, 'readResourceLedger');
  const report = liveScaleTick(root, { tickBudgetSec: 30 });
  const progress = readTickProgress(root);
  const bypass = [...shared.mock.calls, ...full.mock.calls].filter(([p]) => (p ?? ledger.resourceLedgerPath()) === path).length;
  const room = report.lanes.find(l => l.lane === 'pregate')?.room;
  console.log(JSON.stringify({ room, bypass, reads: reads.filter(r => r.path === path && r.source !== 'memory'),
    seconds: progress?.pid === process.pid && progress.phase === 'done' ? progress.phasesSec.room : null }));
}

// With one unmeasured slot per eligible host, only hosts below their RES limit contribute.
function fullRoom(path: string, count: number) {
  const events = ledger.readResourceLedger(path);
  if (events.length !== count) throw new Error('unexpected ledger size: ' + events.length);
  const leases = ledger.slotLeaseRecords(events);
  const actors = foldWorld(events, new Date()).actors;
  return hosts.filter(host => actors.some(a => a.id === 'host:' + host && a.registered) && leases.filter(l => l.host === host && l.state === 'active').length <
    ledger.latestSlotCapacityPolicy(events, 'host', host)!.capacity).length;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-DESK-ROOM-PHASE-SLOW-READ-PROOF',
  title: 'Fresh scale ticks reuse room summaries and reflect lease changes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'room-' + ctx.engine + '-' + ctx.seed);
    const path = ledger.resourceLedgerPath(root);
    mkdirSync(dirname(path), { recursive: true });
    const at = new Date().toISOString();
    const rows = hosts.map(host =>
      line({ event: 'slot-capacity-policy', writer: 'RES', at, policy: { host, kind: 'host', capacity: 2 } }) +
      line({ event: 'world-actor', at, by: 'GUARDIAN', actor: { id: 'host:' + host, kind: 'host', host, registered: true, mode: 'owner',
        meta: { roles: ['gate'], registryHealth: 'ready', readiness: { verdict: 'ready', failed: [], at, passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn'] } } } }) +
      open(host, host, at)).join('');
    const beat = line({ event: 'lease-heartbeat', at, id: 'history', heartbeatAt: at });
    writeFileSync(path, rows);
    const block = beat.repeat(10000);
    for (let i = 0; i < 59; i++) appendFileSync(path, block);
    appendFileSync(path, beat.repeat(9988));

    let offset = 0;
    const cases: [string, number, number?, (() => void)?][] = [
      ['missing', 3, 600000],
      ['warm', 3],
      ['open', 2, undefined, () => appendFileSync(path, open('room-a', 'extra', at))],
      ['release', 3, undefined, () => appendFileSync(path, line({ event: 'lease.released', at, leaseId: 'slot:host:extra', reason: 'done' }))],
      ['compact', 3, 12, () => {
        writeFileSync(path + '.tmp', rows);
        renameSync(path + '.tmp', path);
      }],
      ['compact-reuse', 3],
      ['rewrite', 2, 12, () => writeFileSync(path, rows.replace('"capacity":2', '"capacity":1'))],
      ['rewrite-reuse', 2],
    ];
    for (const [step, expected, count, inject] of cases) {
      inject?.();
      ctx.recorder.step(step);
      const result = JSON.parse(execFileSync(process.execPath, [import.meta.path, root], { encoding: 'utf8' }));
      const size = statSync(path).size;
      const first = result.reads[0];
      const oracle = count === undefined ? undefined : fullRoom(path, count);
      ctx.recorder.event('desk.room', { step, ...result, oracle });
      if (result.room !== expected || (count !== undefined && oracle !== expected) || result.bypass ||
          !(typeof result.seconds === 'number' && result.seconds < 10) || result.reads.length !== 1 ||
          first.source !== (count ? 'full' : 'memo') || first.fromBytes !== (count ? 0 : offset) ||
          first.tailBytes !== size - first.fromBytes)
        return simWorldFailure(JSON.stringify({ result, oracle, expected, offset, size }), step + ': room or ledger read mismatch');
      if (count) offset = size;
    }
    return { ok: true };
  },
}];
