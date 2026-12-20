// GUARDIAN-CAPACITY-DOOR — the test universe: a temp resource ledger ⊕ a temp msg store on a fake clock, GUARDIAN's own-inbox pass
// (src/loop-agent/own-inbox.ts · the key `capacity-door:msg:<id>` already cites the mail, so no extra «근거» tail) with the door in front of a voice that must never be called (LLM 0). Synthetic hosts only.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { answerOwnInbox } from '../../loop-agent/own-inbox.js';
import { activeResourcePools, declareResourcePool, guardianHostLeaseRecords, readResourceLedger, recordSlotCapacityPolicy } from '../../resource-ledger/resource-ledger.js';
import { capacityDoor } from './index.js';
import { admittedPool, liveCapacityDoorPolicy, liveCapacityDoorPorts, roomsFrom } from './live.js';

const root = mkdtempSync(join(tmpdir(), 'gcap-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = Date.parse('2026-12-01T03:00:00.000Z');
const log = (step: string, o: unknown): void => console.log(`GUARDIAN-CAP ${JSON.stringify({ step, ...(o as object) })}`);
const policy = liveCapacityDoorPolicy();
const pool = { purpose: 'gate' as const, fanoutGroupId: 'fg-1',
  members: [{ host: 'gate-a', count: 1, digest: `sha256:${'a'.repeat(64)}`, role: 'executor' as const }],
  fanoutGroup: { shard: { kind: 'gate' as const, input: 'pr', result: 'verdict', fingerprint: 'gate-v1' } },
  fingerprint: { runtime: 'bun-v1', environment: 'linux', skillPacks: [] }, cleanup: { procedure: 'clean-v1', verify: 'verify-v1' } };

test('universe: OP «게이트 슬롯 2 늘려» → GUARDIAN answers in its tick with lease ⊕ pool admission ⊕ receipt · «머신 현황» at once · retries add nothing', async () => {
  const ledger = join(root, 'res', 'events.jsonl');
  let clock = T0;
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const roomA = 4; const roomB = 2;
    declareResourcePool(pool, new Date(T0 - 3_600_000), ledger);
    recordSlotCapacityPolicy({ kind: 'gate-slot', host: 'gate-a', capacity: roomA, version: 'v1' }, new Date(T0 - 3_600_000), ledger);
    recordSlotCapacityPolicy({ kind: 'gate-slot', host: 'gate-b', capacity: roomB, version: 'v1' }, new Date(T0 - 3_600_000), ledger);
    expect(roomsFrom(readResourceLedger(ledger), 'gate-slot', 'gate')).toEqual([{ host: 'gate-a', capacity: 4, used: 1 }, { host: 'gate-b', capacity: 2, used: 0 }]);

    const ask = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', body: '게이트 슬롯 2 늘려' }).id;
    let llm = 0;
    const tick = async (sec: number) => {
      clock = T0 + sec * 1000;
      const now = new Date(clock);
      const ports = liveCapacityDoorPorts(policy, { ledger, now, extraStatus: () => ['pulse 03:00Z'] });
      return answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now, voice: async (m) => {
        const a = await capacityDoor({ id: m.id, from: m.from, body: m.rawBody ?? m.body, at: m.at, refs: m.refs ?? [] }, policy, ports, now);
        if (!a) { llm += 1; throw new Error('voice (LLM) reached'); }
        return { reply: a.reply, refs: [...a.refs], folded: false };
      } });
    };
    const r1 = await tick(60);
    const reply = store.db.query('SELECT id, body, reply_to AS replyTo, created_at AS at FROM msg_messages WHERE sender = ? AND reply_to = ?').get('GUARDIAN', ask) as { id: number; body: string; replyTo: number; at: string };
    const events = readResourceLedger(ledger);
    const lease = guardianHostLeaseRecords(events).find(l => l.leaseId === `guardian:capacity-door-msg-${ask}`)!;
    const rows = events.flatMap(e => e.event === 'res-decision' ? [e.row] : []);
    log('universe-increase', { report: r1, replyAt: reply.at, reply: reply.body, lease: { id: lease.leaseId, state: lease.state, host: lease.request.host }, pool: activeResourcePools(events)[0]!.members, rows: rows.length });
    expect(r1).toEqual({ read: 1, answered: 1, seen: 1, bus: [], failed: [] });
    expect(llm).toBe(0);
    expect(Date.parse(reply.at) - T0).toBe(60000);
    expect(reply.body).toBe(`[GUARDIAN] gate-slot +2 → gate-a (1→3) · lease guardian:capacity-door-msg-${ask} (~07:00Z) · pool gate/fg-1 · 60s (SLA 5m) · capacity-door:msg:${ask}`);
    expect([lease.state, lease.request.host, lease.request.consumer, lease.request.purpose, lease.request.requestedBy]).toEqual(['active', 'gate-a', 'gate-pool', 'gate-slot+2', 'OP']);
    expect(activeResourcePools(events)[0]!.members.map(m => [m.host, m.count])).toEqual([['gate-a', 3]]);
    expect(rows).toEqual([{ source: 'res-tab', actor: 'guardian.capacity-door', action: 'gate-slot+2', host: 'gate-a', decision: 'allow',
      rule: `capacity-door:granted lease=guardian:capacity-door-msg-${ask} pool=gate/fg-1 1->3`, policyVersion: 'guardian-capacity-door@2', ref: `capacity-door:msg:${ask}` }]);

    const q = store.post({ from: 'TC', to: 'GUARDIAN', kind: 'question', body: '머신 현황' }).id;
    const r2 = await tick(60);
    const status = store.db.query('SELECT body FROM msg_messages WHERE sender = ? AND reply_to = ?').get('GUARDIAN', q) as { body: string };
    log('universe-status', { report: r2, reply: status.body });
    expect(r2.answered).toBe(1);
    expect(status.body).toBe(`[수호자 · 현황] gate 풀(쓰는/상한): gate-a 3/4 · gate-b 0/2 · 활성 임대: 슬롯 0 · 호스트 1 · pulse 03:00Z · 답 0초 (SLA 5분) · 영수 capacity-door:msg:${q}`);

    // a crash between admission and reply: the same mail through the door again, and the same lease admitted again
    const now = new Date(T0 + 120_000);
    const ports = liveCapacityDoorPorts(policy, { ledger, now });
    const again = (await capacityDoor({ id: ask, from: 'OP', body: '게이트 슬롯 2 늘려', at: new Date(T0).toISOString() }, policy, ports, now))!;
    const readmit = await ports.admit({ pool: policy.pools[0]!, host: 'gate-a', n: 2, leaseId: `guardian:capacity-door-msg-${ask}` });
    const after = readResourceLedger(ledger);
    log('universe-retry', { again: again.outcome, readmit, pool: activeResourcePools(after)[0]!.members, allowRows: after.filter(e => e.event === 'res-decision' && e.row.decision === 'allow' && e.row.action !== 'status').length });
    expect(again.outcome).toBe('replayed');
    expect(readmit).toEqual({ ok: true, pool: 'gate/fg-1', before: 1, after: 3, replayed: true });
    expect(activeResourcePools(after)[0]!.members.map(m => [m.host, m.count])).toEqual([['gate-a', 3]]);
    expect(after.filter(e => e.event === 'res-decision').length).toBe(2);
  } finally { store.close(); }
});

test('admittedPool: a new host joins the pool with the pool\'s digest as executor · no pool of the purpose → null', () => {
  const next = admittedPool([pool], 'gate', 'gate-b', 2)!;
  expect(next.next.members.map(m => [m.host, m.count, m.role])).toEqual([['gate-a', 1, 'executor'], ['gate-b', 2, 'executor']]);
  expect(next.next.members[1]!.digest).toBe(`sha256:${'a'.repeat(64)}`);
  expect(admittedPool([pool], 'land', 'gate-a', 1)).toBe(null);
});

test('capacity refusal streak is consecutive per purpose, not per lane or replay', async () => {
  const { capacityRefusalStreaks } = await import('./live.js');
  const now = Date.parse('2026-12-16T00:00:00Z');
  const request = (id: string, purpose: string) => ({ v: 1, type: 'request', id, at: new Date(now).toISOString(), by: 'desk', why: '', kind: 'scale-up', lane: 'test-run', requiredHostTag: purpose, slots: 1, ttlMin: 10, expiresAt: new Date(now + 600000).toISOString(), reason: {} }) as any;
  const response = (id: string, decision: string) => ({ v: 1, type: 'response', id: `r-${id}`, at: new Date(now).toISOString(), by: 'guardian', why: 'no candidates', requestId: id, requestKind: 'scale-up', lane: 'test-run', decision, grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0 }) as any;
  const a = request('a', 'userns'), b = request('b', 'userns'), c = request('c', 'other');
  const p = { count: 2, windowMin: 30 };
  expect(capacityRefusalStreaks([a, response('a', 'refused'), c, response('c', 'refused')], now, p)).toHaveLength(0);
  expect(capacityRefusalStreaks([a, response('a', 'refused'), b, response('b', 'approved')], now, p)).toHaveLength(0);
  expect(capacityRefusalStreaks([a, response('a', 'refused'), response('a', 'refused')], now, p)).toHaveLength(0);
  expect(capacityRefusalStreaks([a, response('a', 'refused'), b, response('b', 'refused')], now, p)).toHaveLength(1);
});
