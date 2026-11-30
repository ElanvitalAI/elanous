// UPWARD-MAIL-SUBCOORD-FIRST — the sender rule for mail UP to the HQ (graphs/policies/upward-mail.yaml).
// Literal expectations (rule 11): addresses, refs and line marks are written out here, never rebuilt from product constants.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFederationLadder } from '../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../msg/msg-store.js';
import { opDigestFolds, renderOpDigest, type ParkedItem } from '../../msg/op-machine-digest.js';
import { routeAtEntrance, type EntranceEnvelope } from './entrance.js';
import { readUpwardKpi } from './upward-kpi.js';
import { applyUpwardRoute, readUpwardMailPolicy, upwardHandLadder, upwardMailPolicyFrom, upwardRoute, type UpwardLookups } from './upward-mail.js';

const policy = readUpwardMailPolicy()!;
const fed = buildFederationLadder({ spaces: [
  { coordinator: 'TC', seats: ['TC', 'TC-H-1'] },
  { coordinator: 'JUD', seats: ['JUD', 'JUD-1'] },
  { coordinator: 'OP', seats: ['OP', 'HAND-04', 'HAND-13', 'OPC', 'MK', 'UX', 'BRD'] },
] });
const ladder = { parentOf: (s: string) => fed.parentOf(s), depthOf: (s: string) => fed.depthOf(s) };
const look = (over: Partial<UpwardLookups> = {}): UpwardLookups => ({
  ladder, claimedCellOf: (s) => (s === 'HAND-04' ? 'LAND-QUEUE-1' : null), cellOwnerOf: (c) => (c === 'LAND-QUEUE-1' ? 'TC/land' : null), ...over,
});
const roots: string[] = [];
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

describe('policy file', () => {
  test('the shipped table reads: HQ OP · no count · status/progress to the bus · decision shapes · after a sub-coordinator comes COS', () => {
    expect(policy).not.toBeNull();
    expect(policy.hq).toBe('OP');
    expect('perHour' in policy).toBe(false);
    expect([...policy.statusKinds].sort()).toEqual(['progress', 'status']);
    expect([...policy.decision.kinds]).toEqual(['decision']);
    expect(policy.decision.handRaise).toBe(true);
    expect(policy.afterSubCoordinator).toBe('COS');
    expect([...policy.subCoordinators].sort()).toEqual(['BRD', 'JUD', 'MK', 'TC', 'UX']);
    expect(policy.handFallback).toBe('DSP');
  });
  test('a refused table turns the door off', () => {
    expect(upwardMailPolicyFrom({ version: 2 })).toBeNull();
    expect(upwardMailPolicyFrom({ version: 1, hq: 'OP', hands: { fallback: 'HAND-STEWARD' }, sub_coordinator: { status_kinds: ['status'] } })).toBeNull();
  });
});

describe('① a hand to the HQ', () => {
  test('a shared-pool hand with a cell goes to the cell owner, the row keeps the HQ', () => {
    const m = { from: 'HAND-04', to: 'OP', body: 'LAND-QUEUE-1 진행 중 · 질문 하나', kind: 'request', intent: 'decision' };
    const r = upwardRoute(policy, m, look());
    expect(r).toEqual({ action: 'coordinator', to: 'TC', role: 'hand', why: 'owner of LAND-QUEUE-1' });
    expect(applyUpwardRoute(policy, { to: 'OP', refs: ['cell:LAND-QUEUE-1'] }, r)).toEqual({ to: 'TC', refs: ['cell:LAND-QUEUE-1', 'upward-routed-from:OP'] });
  });
  test('a hand in a sub-coordinator space goes to that coordinator', () => {
    expect(upwardRoute(policy, { from: 'TC-H-1', to: 'OP', body: 'done', kind: 'info' }, look())).toMatchObject({ action: 'coordinator', to: 'TC' });
    expect(upwardRoute(policy, { from: 'JUD-1', to: 'OP', body: 'verdict', kind: 'report' }, look())).toMatchObject({ action: 'coordinator', to: 'JUD' });
  });
  test('a shared-pool hand without a cell goes to DSP (the dispatcher · was HAND-STEWARD)', () => {
    expect(upwardRoute(policy, { from: 'HAND-13', to: 'OP', body: 'idle', kind: 'status' }, look())).toMatchObject({ action: 'coordinator', to: 'DSP' });
  });
  test('urgent mail and an answer to the HQ go straight up', () => {
    const base = { from: 'HAND-13', to: 'OP', body: 'x', kind: 'request' };
    for (const m of [{ ...base, priority: 1 }, { ...base, crownDirective: 'CEO line' }, { ...base, body: '🚨 main broken' }, { ...base, refs: ['security:token-leak'] },
      { ...base, kind: 'incident' }, { ...base, refs: ['money:spend-cap'] }, { ...base, intent: 'alert' }, { ...base, replyTo: 41 }])
      expect(upwardRoute(policy, m, look()).action).toBe('pass');
  });
  test('the HQ, COS, machine senders and non-hand seats are not touched', () => {
    for (const from of ['OP', 'COS', 'CLAUDE-OP', 'GUARDIAN', 'LAND-GRAPH', 'SPACE-STEWARD', 'OPC'])
      expect(upwardRoute(policy, { from, to: 'OP', body: 'x', kind: 'info' }, look()).action).toBe('pass');
    expect(upwardRoute(policy, { from: 'HAND-04', to: 'TC', body: 'x', kind: 'info' }, look()).action).toBe('pass');
  });
});

describe('② a sub-coordinator to the HQ', () => {
  test('a status post becomes a bus line in its own space', () => {
    expect(upwardRoute(policy, { from: 'TC', to: 'OP', body: '진행 3/5', kind: 'status' }, look())).toEqual({ action: 'bus', space: 'TC', role: 'sub-coordinator' });
  });
  test('(a) a decision shape stays addressed to OP, stamped for the COS important lane — whatever the hour', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ kind: 'decision' }, 'kind decision'],
      [{ kind: 'request', refs: ['block:blk-1', 'reason:DEPENDENCY_WAIT'] }, 'a ✋'],
      [{ kind: 'request', refs: ['reason:CROSS_SCOPE'] }, 'reason CROSS_SCOPE'],
      [{ kind: 'info', refs: ['reason:PRIORITY_CONFLICT'] }, 'reason PRIORITY_CONFLICT'],
      [{ kind: 'request', refs: ['decision:D-77'] }, 'ref decision:D-77'],
      [{ kind: 'request', refs: ['release:0.4.1'] }, 'ref release:0.4.1'],
      [{ kind: 'info', refs: ['irreversible'] }, 'ref irreversible'],
    ];
    for (const [extra, why] of cases)
      expect(upwardRoute(policy, { from: 'BRD', to: 'OP', body: 'q', ...extra }, look())).toEqual({ action: 'decision', role: 'sub-coordinator', why });
    const bare: { to: string; refs?: string[]; intent?: string } = { to: 'OP' };
    expect(applyUpwardRoute(policy, bare, { action: 'decision', role: 'sub-coordinator', why: 'kind decision' })).toEqual({ to: 'OP', intent: 'decision', refs: ['upward:decision'] });
  });
  test('(b) a question, a request, coordination or a report goes to the 30-min card only', () => {
    for (const kind of ['question', 'request', 'coord', 'report', 'info']) {
      const r = upwardRoute(policy, { from: 'TC', to: 'OP', body: 'q', kind, intent: kind === 'request' ? 'decision' : 'info' }, look());
      expect(r).toEqual({ action: 'fold', role: 'sub-coordinator' });
      expect(applyUpwardRoute(policy, { to: 'OP', refs: ['cell:X-1'] }, r)).toEqual({ to: 'OP', refs: ['cell:X-1', 'upward:fold'] });
    }
  });
});

describe('③ the ✋ ladder', () => {
  test('a sub-coordinator climbs to COS, COS to the HQ, a hand to its coordinator', () => {
    const l = upwardHandLadder(fed, policy);
    expect(l.parentOf('TC')).toBe('COS');
    expect(l.parentOf('JUD')).toBe('COS');
    expect(l.parentOf('COS')).toBe('OP');
    expect(l.parentOf('TC-H-1')).toBe('TC');
    expect(l.parentOf('OP')).toBe('CEO');
    expect(l.hq).toBe('OP');
  });
});

describe('entrance', () => {
  const env = (e: Partial<EntranceEnvelope>): EntranceEnvelope => ({ from: 'HAND-04', to: 'OP', body: 'x', ...e }) as EntranceEnvelope;
  const opts = { classifyHand: null, cells: { claimedCellOf: () => null, cellOwnerOf: () => null }, parentOf: null, upwardPolicy: policy, upwardLadder: ladder, isLive: () => true };
  test('a hand post is moved to its coordinator with one line for the sender', async () => {
    const e = env({ from: 'TC-H-1', kind: 'info' });
    const moves = await routeAtEntrance(e, opts);
    expect(e.to).toBe('TC');
    expect(e.refs).toEqual(['upward-routed-from:OP']);
    expect(moves.map((m) => [m.kind, m.to, m.into])).toEqual([['upward-route', 'OP', 'TC']]);
  });
  test('a sub-coordinator status post returns the bus move and stays addressed', async () => {
    const e = env({ from: 'TC', kind: 'status' });
    const moves = await routeAtEntrance(e, opts);
    expect(moves.map((m) => [m.kind, m.busSpace])).toEqual([['upward-bus', 'TC']]);
    expect(e.to).toBe('OP');
  });
  test('the door is off with no ladder', async () => {
    const e = env({ from: 'TC-H-1', kind: 'info' });
    expect(await routeAtEntrance(e, { ...opts, upwardLadder: null })).toEqual([]);
    expect(e.to).toBe('OP');
  });
});

describe('the HQ 30-min card and the KPI', () => {
  test('a folded post waits for the digest; the card shows ❓ / ✅ lines', () => {
    expect(opDigestFolds({ from: 'BRD', to: 'OP', body: 'q', refs: ['upward:fold'] })).toBe(true);
    expect(opDigestFolds({ from: 'BRD', to: 'OP', body: 'q', refs: ['upward:decision'] })).toBe(false);
    expect(opDigestFolds({ from: 'BRD', to: 'OP', body: '🚨 q', refs: ['upward:fold'] })).toBe(false);
    const items: ParkedItem[] = [
      { id: 7, sender: 'BRD', kind: 'request', intent: 'decision', body: '보드 정리안 승인?', refs: ['upward:fold'], createdAt: '2026-11-30T08:10:00Z' },
      { id: 8, sender: 'TC', kind: 'info', intent: 'info', body: 'LAND-QUEUE-1 착지', refs: ['upward:fold'], createdAt: '2026-11-30T08:20:00Z' },
    ];
    const card = renderOpDigest(items);
    expect(card).toContain('서브 조율자 묶음 (2):');
    expect(card).toContain('  ❓ BRD/request #p7: 보드 정리안 승인?');
    expect(card).toContain('  ✅ TC/info #p8: LAND-QUEUE-1 착지');
  });
  test('the KPI reads the ledger (up = to OP ⊕ decisions via COS ⊕ card · against closed in area)', () => {
    const root = mkdtempSync(join(tmpdir(), 'upward-kpi-')); roots.push(root);
    const store = new MsgStore(join(root, 'msg', 'messages.db'));
    try {
      store.append({ from: 'TC', to: 'OP', body: 'a', kind: 'request' });
      store.append({ from: 'TC', to: 'COS', body: 'b', kind: 'decision', refs: ['upward:decision', 'forwarded-from:OP'] });
      store.append({ from: 'TC', to: 'TC-H-1', body: 'answer', kind: 'info', replyTo: 1 });
      store.append({ from: 'HAND-04', to: 'TC', body: 'moved', kind: 'info', refs: ['upward-routed-from:OP'] });
      store.append({ from: 'HAND-13', to: 'OP', body: 'direct', kind: 'info' });
      store.append({ from: 'HAND-13', to: 'OP', body: '🚨 direct', kind: 'info' });
      const k = readUpwardKpi(store.db, policy, { nowMs: Date.now(), windowMin: 60, ladder });
      expect(k.hqInbound).toBe(3);
      expect(k.hqInboundPerHour).toBe(3);
      expect(k.subs.find((s) => s.seat === 'TC')).toEqual({ seat: 'TC', toHq: 1, decisions: 1, folded: 0, busStatus: 0, closed: 1, absorbed: 1, upRatio: 1 });
      expect(k.handsDirect).toEqual([{ seat: 'HAND-13', nonUrgent: 1, urgent: 1 }]);
      expect(k.handsDirectNonUrgent).toBe(1);
    } finally { store.close(); }
  });
});
