import { deepStrictEqual, strictEqual } from 'node:assert';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { join } from 'node:path';
import { ledgerTestRoot } from './ledger-test-root.js';
import { decideWorldEvents, readResourceLedger, readResourceLedgerShared, recordWorldEvents, recordWorldEventsWith } from '../../../resource-ledger/resource-ledger.js';
import { readWorldView } from '../../../resource-ledger/room-view.js';
import { currentWorld } from '../../../state/quick-db.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scratch = ledgerTestRoot();
// 출처: #54038 대체 요청의 시간당 20 hosts, 60 minutes 검증 장면.
const hosts = 20, minutes = 60;
const epoch = Date.parse('2026-01-01T00:00:00.000Z');
const iso = (minute: number) => new Date(epoch + minute * 60_000).toISOString();
const count = (path: string) => readFileSync(path, 'utf8').trim().split('\n').length;

function event(host: number, minute: number, seed: number, writer: number): WorldActorEvent {
  const at = iso(minute), n = host + minute + seed;
  const by = ['loop:guardian/lease', 'loop:guardian/body-room', 'loop:heal/readiness'][writer]!;
  const meta = writer === 0
    ? { load1: n, diskFreeMb: n + 1, diskFreeGb: n + 2, memAvailGb: n + 3, cpuUsed: n + 4, cpuTicks: n + 5, factsAt: at, heartbeatAt: at, lastHeartbeatAt: at, lastHeartbeatSource: `source-${n}`, leases: n }
    : writer === 1
      ? { bodyRoom: { at, admitted: n, queued: n + 1 } }
      : { readiness: { verdict: 'ready', at, last_pass: at, checks: { probe: { ok: true, at, duration_ms: n, elapsedMs: n } } }, capability: { verdict: 'ready', at, last_pass: at, latencyMs: n } };
  return { event: 'world-actor', at, by, actor: { id: `host-${host}`, kind: 'host', mode: writer === 2 ? 'owner' : 'discover', meta } };
}

// 출처: #54038 대체 요청의 격리·복귀와 실변경 시각을 한 시간 안에 배치한다.
function hourChange(minute: number, seed: number): WorldActorEvent | null {
  const writer = minute === 30 || minute === 31 ? 2 : 0;
  const base = event(0, minute, seed, writer);
  if (minute === 15 || minute === 20) return { ...base, actor: { ...base.actor, mode: 'owner', declaredState: minute === 15 ? 'off' : 'live' } };
  if (minute === 25) return { ...base, actor: { ...base.actor, meta: { ...base.actor.meta, roles: ['worker'] } } };
  if (minute === 30 || minute === 31) return { ...base, actor: { ...base.actor, meta: { ...base.actor.meta, readiness: { verdict: minute === 30 ? 'blocked' : 'ready', at: iso(minute), checks: { probe: { ok: minute === 31, at: iso(minute), duration_ms: minute } } } } } };
  if (minute === 40 || minute === 41) return { ...base, actor: { ...base.actor, meta: { ...base.actor.meta, unreachableSince: minute === 40 ? iso(minute) : null } } };
  if (minute === 50) return { ...base, by: 'GUARDIAN', actor: { ...base.actor, meta: { ...base.actor.meta, roles: ['guardian'] } } };
  return null;
}

function verifyRealChanges(actual: string, reference: string, seed: number): void {
  const patch = (minute: number, writer: number, meta: Record<string, unknown>, state?: 'off' | 'live'): WorldActorEvent => {
    const base = event(0, minute, seed, writer);
    return { ...base, actor: { ...base.actor, ...(state ? { mode: 'owner' as const, declaredState: state } : {}), meta: { ...base.actor.meta, ...meta } } };
  };
  const readiness = (ok: boolean, minute: number) => ({ verdict: ok ? 'ready' : 'blocked', at: iso(minute), checks: { probe: { ok, at: iso(minute), duration_ms: minute } } });
  const changes: WorldActorEvent[] = [
    patch(62, 0, {}, 'off'),
    patch(63, 0, {}, 'live'),
    patch(64, 0, { roles: ['worker'] }),
    patch(65, 2, { readiness: readiness(false, 65) }),
    patch(66, 2, { readiness: readiness(true, 66) }),
    patch(67, 0, { unreachableSince: iso(67) }),
    patch(68, 0, { unreachableSince: null }),
    { ...patch(70, 0, { roles: ['guardian'] }), by: 'GUARDIAN' },
  ];
  const apply = (row: WorldActorEvent, real: boolean) => {
    const before = count(actual);
    recordWorldEventsWith(actual, () => [row]);
    recordWorldEvents([row], reference);
    strictEqual(count(actual), before + (real ? 1 : 0), `${row.at}: incorrect append count`);
    const now = new Date(row.at), expected = foldWorld(readResourceLedger(reference), now);
    deepStrictEqual(foldWorld(readResourceLedger(actual), now), expected, `${row.at}: direct reader`);
    deepStrictEqual(foldWorld(readResourceLedgerShared(actual), now), expected, `${row.at}: shared reader`);
    deepStrictEqual(readWorldView(actual, now), expected, `${row.at}: room reader`);
    deepStrictEqual(currentWorld(now, actual), expected, `${row.at}: kept world`);
  };
  apply(event(0, 61, seed, 0), false);
  for (const row of changes) {
    if (row.by === 'GUARDIAN') apply(event(0, 69, seed, 0), false);
    apply(row, true);
  }
  apply(event(0, 71, seed, 0), false);
}

export function runHeldRowsHour(seed: number): { before: number; after: number; baseline: number } {
  const dir = mkdtempSync(join(scratch, 'held-hour-'));
  try {
    const actual = join(dir, 'events.jsonl'), reference = join(dir, 'reference.jsonl');
    const mixed = join(dir, 'mixed.jsonl'), mixedReference = join(dir, 'mixed-reference.jsonl');
    for (let writer = 0; writer < 3; writer++) {
      const rows = Array.from({ length: hosts }, (_, host) => event(host, 0, seed, writer));
      recordWorldEventsWith(actual, () => rows);
      recordWorldEvents(rows, reference);
      recordWorldEventsWith(mixed, () => rows);
      recordWorldEvents(rows, mixedReference);
    }
    const baseline = count(actual);
    for (let minute = 1; minute <= minutes; minute++) {
      for (let writer = 0; writer < 3; writer++) {
        const rows = Array.from({ length: hosts }, (_, host) => event(host, minute, seed, writer));
        if (writer === 2) decideWorldEvents(actual, () => rows);
        else recordWorldEventsWith(actual, () => rows);
        recordWorldEvents(rows, reference);
        // 출처: #54038 대체 요청의 실패→복구 전환에서 중복 통과 행을 만들지 않는다.
        const mixedRows = minute === 31 && writer === 2 ? rows.slice(1) : rows;
        if (writer === 2) decideWorldEvents(mixed, () => mixedRows);
        else recordWorldEventsWith(mixed, () => mixedRows);
        recordWorldEvents(mixedRows, mixedReference);
      }
      const change = hourChange(minute, seed);
      if (change) {
        const before = count(mixed);
        recordWorldEventsWith(mixed, () => [change]);
        recordWorldEvents([change], mixedReference);
        strictEqual(count(mixed), before + 1, `minute ${minute}: real change did not append`);
      }
      const now = new Date(iso(minute));
      const expected = foldWorld(readResourceLedger(reference), now);
      strictEqual(count(actual), baseline, `minute ${minute}: ledger grew`);
      deepStrictEqual(foldWorld(readResourceLedger(actual), now), expected, `minute ${minute}: readResourceLedger`);
      deepStrictEqual(foldWorld(readResourceLedgerShared(actual), now), expected, `minute ${minute}: readResourceLedgerShared`);
      deepStrictEqual(readWorldView(actual, now), expected, `minute ${minute}: readWorldView`);
      deepStrictEqual(currentWorld(now, actual), expected, `minute ${minute}: currentWorld`);
      const expectedMixed = foldWorld(readResourceLedger(mixedReference), now);
      deepStrictEqual(foldWorld(readResourceLedger(mixed), now), expectedMixed, `minute ${minute}: mixed readResourceLedger`);
      deepStrictEqual(foldWorld(readResourceLedgerShared(mixed), now), expectedMixed, `minute ${minute}: mixed readResourceLedgerShared`);
      deepStrictEqual(readWorldView(mixed, now), expectedMixed, `minute ${minute}: mixed readWorldView`);
    }
    const result = { before: count(reference), after: count(actual), baseline };
    verifyRealChanges(actual, reference, seed);
    return result;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function verifyEdges(seed: number): Promise<void> {
  const dir = mkdtempSync(join(scratch, 'held-edges-'));
  try {
    const ledger = join(dir, 'events.jsonl'), held = `${ledger}.held.json`;
    recordWorldEventsWith(ledger, () => [event(0, 0, seed, 0)]);
    recordWorldEventsWith(ledger, () => [event(0, 1, seed, 0)]);
    strictEqual(readWorldView(ledger, new Date(iso(1))).actors[0]!.meta.load1, seed + 1);
    rmSync(held);
    strictEqual(foldWorld(readResourceLedger(ledger), new Date(iso(1))).actors[0]!.meta.load1, seed);
    writeFileSync(held, '{');
    strictEqual(foldWorld(readResourceLedgerShared(ledger), new Date(iso(1))).actors[0]!.updatedAt, iso(0));
    rmSync(held);
    mkdirSync(held);
    strictEqual(readWorldView(ledger, new Date(iso(1))).actors[0]!.meta.load1, seed, 'unreadable held path');
    rmSync(held, { recursive: true, force: true });

    const script = 'const m=await import(process.argv[1]);const row=JSON.parse(process.argv[3]);m.recordWorldEventsWith(process.argv[2],()=>[row]);';
    const moduleUrl = new URL('../../../resource-ledger/resource-ledger.ts', import.meta.url).href;
    const updates = [event(0, 2, seed, 0), event(0, 2, seed, 1)];
    const children = updates.map(row => Bun.spawn([process.execPath, '-e', script, moduleUrl, ledger, JSON.stringify(row)], { stdout: 'pipe', stderr: 'pipe' }));
    deepStrictEqual(await Promise.all(children.map(child => child.exited)), [0, 0], 'simultaneous writers');
    const simultaneous = readWorldView(ledger, new Date(iso(2))).actors[0]!;
    strictEqual(simultaneous.meta.load1, seed + 2);
    deepStrictEqual(simultaneous.meta.bodyRoom, updates[1]!.actor.meta!.bodyRoom);

    let calls = 0;
    decideWorldEvents(ledger, () => {
      calls++;
      if (calls === 1) recordWorldEventsWith(ledger, () => [event(0, 3, seed, 0)]);
      return [event(0, 4, seed, 0)];
    });
    strictEqual(calls, 2, 'builder must rerun after held-file change');
    strictEqual(readWorldView(ledger, new Date(iso(4))).actors[0]!.meta.load1, seed + 4);
    recordWorldEvents([{ ...event(0, 2, seed, 0), by: 'GUARDIAN' }], ledger);
    const latest = readWorldView(ledger, new Date(iso(4))).actors[0]!;
    strictEqual(latest.meta.load1, seed + 4, 'older ledger row masked a newer held measurement');
    strictEqual(latest.updatedAt, iso(4));
    const stale = resolveFacts({ actors: [latest], ledger: null, policy: null, tagSchema: null, now: new Date('2026-12-06T06:00:00.000Z') }).hosts.find(host => host.host === 'host-0');
    strictEqual(stale?.load1, null, 'old held measurement was treated as fresh');

    // A process of the version before this one still runs: it appends without knowing the held file.
    appendFileSync(ledger, `${JSON.stringify({ ...event(0, 3, seed, 0), by: 'GUARDIAN', actor: { id: 'host-0', kind: 'host', mode: 'owner', meta: { isolated: 'by an older version' } } })}\n`);
    strictEqual(readWorldView(ledger, new Date(iso(4))).actors[0]!.meta.isolated, 'by an older version', 'a held row hid a real change');
    strictEqual(readWorldView(ledger, new Date(iso(4))).actors[0]!.meta.load1, seed + 4);

    const at = iso(0), who = { kind: 'seat', id: 'SIM', source: 'env:ELANOUS_TRACK', chain: [] };
    const allocation = [
      { event: 'alloc.reserve', at, id: 'old', who, purpose: { kind: 'work' }, resource: { type: 'llm', provider: 'codex' }, amount: {}, ttlMs: 3600000, consumer: 'test' },
      { event: 'alloc.grant', at, id: 'old', resource: { type: 'llm', provider: 'codex' }, expiresAt: at, mode: 'granted', reason: 'test', alerts: [] },
      { event: 'alloc.release', at, id: 'old', by: 'test', usage: { basis: 'caller' } },
    ];
    appendFileSync(ledger, allocation.map(row => `${JSON.stringify(row)}\n`).join(''));
    const now = new Date('2026-12-06T06:00:00.000Z'), before = readWorldView(ledger, now);
    const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
    strictEqual(compactResourceLedger(ledger, { ...policy, minBytes: 0 }, now).outcome, 'compacted');
    strictEqual(before.actors[0]!.meta.load1, seed + 4);
    deepStrictEqual(readWorldView(ledger, now), before, 'compaction changed world');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-WRITES-ONLY-REAL-CHANGES',
  title: 'Moving host measurements do not grow the ledger',
  async run(ctx) {
    try {
      const rows = runHeldRowsHour(ctx.seed);
      await verifyEdges(ctx.seed);
      ctx.recorder.event('ledger.hour', { seed: ctx.seed, ...rows });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.message : String(error));
    }
  },
}];
