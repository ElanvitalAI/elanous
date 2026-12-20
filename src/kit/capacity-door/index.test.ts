// GUARDIAN-CAPACITY-DOOR — the door on fake ports (fake clock · fake mail · fake lease / pool) — expectations are independent literals.
// One `GUARDIAN-CAP {json}` line per step (the raw log reads them).
import { expect, test } from 'bun:test';
import { capacityDoor, classifyAsk, normalizeAsk, parseCapacityDoorPolicy, type CapacityDoorPorts, type DoorReceipt, type HostRoom, type LeaseResult } from './index.js';
import { liveCapacityDoorPolicy } from './live.js';

const policy = liveCapacityDoorPolicy();
const T0 = Date.parse('2026-12-01T03:00:00.000Z');
const fourHoursOn = '2026-12-01T07:00:00.000Z'; // T0 + the policy's lease_ttl_min
const at = (sec: number): Date => new Date(T0 + sec * 1000);
const room = (host: string, ceilingSlots: number, inPool: number): HostRoom => ({ host, capacity: ceilingSlots, used: inPool });
const log = (step: string, o: unknown): void => console.log(`GUARDIAN-CAP ${JSON.stringify({ step, ...(o as object) })}`);

function fakePorts(rooms: HostRoom[], o: { leaseState?: LeaseResult['state']; admitFails?: string } = {}) {
  const receipts: DoorReceipt[] = []; const released: string[] = [];
  const calls = { lease: 0, admit: 0 };
  const used = new Map(rooms.map(r => [r.host, r.used]));
  const ports: CapacityDoorPorts = {
    findReceipt: (key) => receipts.find(r => r.key === key) ?? null,
    recordReceipt: (r) => { receipts.push(r); },
    scale: async () => { throw new Error('unexpected scale'); },
    rooms: () => rooms.map(r => ({ ...r, used: used.get(r.host) ?? 0 })),
    lease: (req) => { calls.lease += 1; return { leaseId: `guardian:${req.requestId}`, state: o.leaseState ?? 'active', expiresAt: req.expiresAt, ...(o.leaseState && o.leaseState !== 'active' ? { reason: 'exclusive-lease-conflict' } : {}) }; },
    admit: (req) => {
      calls.admit += 1;
      if (o.admitFails) return { ok: false, reason: o.admitFails };
      const before = used.get(req.host) ?? 0; used.set(req.host, before + req.n);
      return { ok: true, pool: 'gate/fg-1', before, after: before + req.n, replayed: false };
    },
    release: (id) => { released.push(id); },
    status: () => [...used].map(([h, n]) => `${h} ${n}`),
  };
  return { ports, receipts, released, calls, used };
}
const mail = (id: number, from: string, body: string, sec = 0, refs: string[] = []) => ({ id, from, body, at: at(sec).toISOString(), refs });

test('policy: the YAML parses to the literal door (5 min SLA · authorised seats · step 4 · 240 min lease)', () => {
  expect(policy.answerSlaMs).toBe(300000);
  expect(policy.requesters).toEqual(['OP', 'TC', 'DIRECTOR', 'CLAUDE-OP']);
  expect(policy.pools[0]!.maxStep).toBe(4);
  expect(policy.request.leaseTtlMs).toBe(14400000);
  expect(policy.pools[0]!.poolPurpose).toBe('gate');
  expect(() => parseCapacityDoorPolicy({ answer_sla_min: 5 })).toThrow('pools.max_step');
});

test('grammar: whole-body phrasings and the structured ref — anything else is the voice\'s', () => {
  expect(normalizeAsk('  게이트   슬롯 2 늘려! ')).toBe('게이트 슬롯 2 늘려');
  expect(classifyAsk('게이트 슬롯 2 늘려', [], policy)).toEqual({ kind: 'increase', pool: 'gate-slot', n: 2 });
  expect(classifyAsk('게이트 슬롯 3개 늘려 주세요.', [], policy)).toEqual({ kind: 'increase', pool: 'gate-slot', n: 3 });
  expect(classifyAsk('Gate slot +1', [], policy)).toEqual({ kind: 'increase', pool: 'gate-slot', n: 1 });
  expect(classifyAsk('아무 말', ['capacity:gate-slot:+2'], policy)).toEqual({ kind: 'increase', pool: 'gate-slot', n: 2 });
  expect(classifyAsk('머신 현황', [], policy)).toEqual({ kind: 'status' });
  expect(classifyAsk('현황?', [], policy)).toBe(null);
  expect(classifyAsk('게이트 슬롯 2 늘려야 할까? 이유는 …', [], policy)).toBe(null);
  expect(classifyAsk('어제 회의 정리 부탁', [], policy)).toBe(null);
});

test('OP «게이트 슬롯 2 늘려» → answered in 90 s (SLA 5 min) with the lease ⊕ the pool admission ⊕ one receipt', async () => {
  const f = fakePorts([room('gate-a', 4, 3), room('gate-b', 6, 2)]);
  const a = (await capacityDoor(mail(17, 'OP', '게이트 슬롯 2 늘려', 0), policy, f.ports, at(90)))!;
  log('op-increase', { outcome: a.outcome, elapsedMs: a.elapsedMs, withinSla: a.withinSla, lease: a.lease, admit: a.admit, receipts: f.receipts.length, reply: a.reply });
  expect(a.outcome).toBe('granted');
  expect(a.withinSla).toBe(true);
  expect(a.elapsedMs).toBe(90000);
  expect(a.lease).toEqual({ leaseId: 'guardian:capacity-door-msg-17', state: 'active', expiresAt: fourHoursOn });
  expect(a.admit).toEqual({ ok: true, pool: 'gate/fg-1', before: 2, after: 4, replayed: false });
  expect(a.reply).toBe('[GUARDIAN] gate-slot +2 → gate-b (2→4) · lease guardian:capacity-door-msg-17 (~07:00Z) · pool gate/fg-1 · 90s (SLA 5m) · capacity-door:msg:17');
  expect(a.refs).toEqual(['msg:17', 'capacity-door:msg:17', 'lease:guardian:capacity-door-msg-17', 'pool:gate/fg-1']);
  expect(f.receipts).toEqual([{ key: 'capacity-door:msg:17', action: 'gate-slot+2', host: 'gate-b', decision: 'allow', rule: 'capacity-door:granted lease=guardian:capacity-door-msg-17 pool=gate/fg-1 2->4', reply: a.reply }]);
});

test('status query → immediate answer (0 s) from the ledger ⊕ one receipt · open to any seat', async () => {
  const f = fakePorts([room('gate-a', 4, 3)]);
  const a = (await capacityDoor(mail(18, 'HAND-X', '머신 현황', 0), policy, f.ports, at(0)))!;
  log('status', { outcome: a.outcome, elapsedMs: a.elapsedMs, receipts: f.receipts.length, reply: a.reply });
  expect(a.outcome).toBe('status');
  expect(a.reply).toBe('[수호자 · 현황] gate-a 3 · 답 0초 (SLA 5분) · 영수 capacity-door:msg:18');
  expect(f.receipts.map(r => [r.action, r.host, r.decision, r.rule])).toEqual([['status', 'all', 'allow', 'capacity-door:status']]);
  expect(f.calls).toEqual({ lease: 0, admit: 0 });
});

test('unauthorised sender → refused with the reason · nothing leased', async () => {
  const f = fakePorts([room('gate-a', 8, 0)]);
  const a = (await capacityDoor(mail(19, 'hand-x', '게이트 슬롯 2 늘려', 0), policy, f.ports, at(30)))!;
  log('unauthorised', { outcome: a.outcome, reason: a.reason, calls: f.calls, reply: a.reply });
  expect(a.outcome).toBe('refused');
  expect(a.reason).toBe('not-authorised');
  expect(a.reply).toBe('[GUARDIAN declined] gate-slot +2 — HAND-X is not authorised · 30s (SLA 5m) · capacity-door:msg:19');
  expect(f.calls).toEqual({ lease: 0, admit: 0 });
  expect(f.receipts.map(r => [r.host, r.decision, r.rule])).toEqual([['none', 'deny', 'capacity-door:refused:not-authorised']]);
});

test('no capacity → refused with the best room named · nothing leased', async () => {
  const f = fakePorts([room('gate-a', 4, 3), room('gate-b', 2, 2)]);
  const a = (await capacityDoor(mail(20, 'OP', '게이트 슬롯 2 늘려', 0), policy, f.ports, at(60)))!;
  log('no-capacity', { outcome: a.outcome, reason: a.reason, calls: f.calls, reply: a.reply });
  expect(a.outcome).toBe('refused');
  expect(a.reason).toBe('no-capacity');
  expect(a.reply).toBe('[GUARDIAN declined] gate-slot +2 — insufficient budget on gate-a (3/4) · 60s (SLA 5m) · capacity-door:msg:20');
  expect(f.calls).toEqual({ lease: 0, admit: 0 });
  const none = (await capacityDoor(mail(21, 'OP', '게이트 슬롯 1 늘려', 0), policy, fakePorts([]).ports, at(1)))!;
  expect(none.reply).toBe('[GUARDIAN declined] gate-slot +1 — no RES host budget · 1s (SLA 5m) · capacity-door:msg:21');
});

test('duplicate request is idempotent: the same mail twice · the same capacity-key on two mails → one lease, one admission, one receipt', async () => {
  const f = fakePorts([room('gate-a', 8, 0)]);
  const first = (await capacityDoor(mail(22, 'OP', '게이트 슬롯 2 늘려', 0), policy, f.ports, at(10)))!;
  const again = (await capacityDoor(mail(22, 'OP', '게이트 슬롯 2 늘려', 0), policy, f.ports, at(70)))!;
  const k1 = (await capacityDoor(mail(23, 'OP', '게이트 슬롯 1 늘려', 0, ['capacity-key:night-1']), policy, f.ports, at(80)))!;
  const k2 = (await capacityDoor(mail(24, 'OP', '게이트 슬롯 1 늘려', 0, ['capacity-key:night-1']), policy, f.ports, at(90)))!;
  log('duplicate', { outcomes: [first.outcome, again.outcome, k1.outcome, k2.outcome], calls: f.calls, receipts: f.receipts.length, used: f.used.get('gate-a') });
  expect([first.outcome, again.outcome, k1.outcome, k2.outcome]).toEqual(['granted', 'replayed', 'granted', 'replayed']);
  expect(f.calls).toEqual({ lease: 2, admit: 2 });
  expect(f.receipts.map(r => r.key)).toEqual(['capacity-door:msg:22', 'capacity-door:key:night-1']);
  expect(f.used.get('gate-a')).toBe(3);
  expect(again.reply.startsWith('[GUARDIAN replay] [GUARDIAN] gate-slot +2 → gate-a (0→2)')).toBe(true);
});

test('over the step · lease denied · admission failed → refused with the reason (a failed admission returns the lease) · late is marked', async () => {
  const over = (await capacityDoor(mail(25, 'OP', '게이트 슬롯 9 늘려', 0), policy, fakePorts([room('gate-a', 20, 0)]).ports, at(5)))!;
  expect([over.outcome, over.reason]).toEqual(['refused', 'over-step']);
  const denied = fakePorts([room('gate-a', 8, 0)], { leaseState: 'denied' });
  const d = (await capacityDoor(mail(26, 'OP', '게이트 슬롯 1 늘려', 0), policy, denied.ports, at(5)))!;
  expect([d.outcome, d.reason, denied.calls.admit]).toEqual(['refused', 'lease-denied', 0]);
  const broken = fakePorts([room('gate-a', 8, 0)], { admitFails: 'resource pool replacement stale' });
  const b = (await capacityDoor(mail(27, 'OP', '게이트 슬롯 1 늘려', 0), policy, broken.ports, at(400)))!;
  log('refusals', { over: over.reason, denied: d.reason, admission: b.reason, released: broken.released, late: broken.receipts[0]?.rule });
  expect([b.outcome, b.reason, b.withinSla]).toEqual(['refused', 'admission-failed', false]);
  expect(broken.released).toEqual(['guardian:capacity-door-msg-27']);
  expect(broken.receipts[0]!.rule).toBe('capacity-door:refused:admission-failed late');
  expect(b.reply).toContain('400s (SLA 5m exceeded)');
});
