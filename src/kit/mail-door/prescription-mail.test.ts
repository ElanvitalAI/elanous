import { describe, expect, test } from 'bun:test';
import { fanoutDoor, fanoutOwners, readPrescriptionMailPolicy, requestDuty } from './prescription-mail.js';

const policy = readPrescriptionMailPolicy()!;
const now = new Date('2026-12-11T03:00:00.000Z');
const known = new Set(['OP', 'COS', 'DSP', 'GUARDIAN', 'TRAIN-MANAGER', 'GATE-DESK', 'BRD']);

describe('prescription-mail request duty', () => {
  test('an OP coord with no intent becomes a request with the policy deadline', () => {
    const p = requestDuty({ from: 'OP', to: 'DSP', cls: 'coord', intent: null, explicitNeedsReply: null, deadlineAt: null, named: true }, policy, now);
    expect(p?.intent).toBe('request');
    expect(Date.parse(p!.deadlineAt) - now.getTime()).toBe(policy.requestDuty.defaultDeadlineMin * 60_000);
  });
  test('the sender keeps its own deadline · decision intent', () => {
    expect(requestDuty({ from: 'OP', to: 'DSP', cls: 'request', intent: 'decision', explicitNeedsReply: null, deadlineAt: '2026-12-11T05:30:00.000Z' }, policy, now))
      .toMatchObject({ intent: 'decision', deadlineAt: '2026-12-11T05:30:00.000Z' });
  });
  test('no duty: another sender · explicit no-reply · typed info intent · inferred kind · group · passive kind', () => {
    const base = { from: 'OP', to: 'DSP', cls: 'request', intent: null, explicitNeedsReply: null, deadlineAt: null } as const;
    expect(requestDuty({ ...base, from: 'TC' }, policy, now)).toBeNull();
    expect(requestDuty({ ...base, explicitNeedsReply: false }, policy, now)).toBeNull();
    expect(requestDuty({ ...base, intent: 'info' }, policy, now)).toBeNull();
    expect(requestDuty({ ...base, named: false }, policy, now)).toBeNull();
    expect(requestDuty({ ...base, to: 'group:hands' }, policy, now)).toBeNull();
    expect(requestDuty({ ...base, cls: 'notice' }, policy, now)).toBeNull();
    expect(requestDuty(base, null, now)).toBeNull();
  });
});

describe('prescription-mail fan-out owners', () => {
  const mail = (body: string, refs: string[] = []) => ({ from: 'OP', body, refs });
  test('the first-line header «→ A·B·C:» names the owners', () => {
    expect(fanoutOwners(mail('OP(착지 감사 11:39) → TRAIN-MANAGER·GATE-DESK·BRD: 착지 1h 7'), known, policy, 'COS')).toEqual(['TRAIN-MANAGER', 'GATE-DESK', 'BRD']);
  });
  test('refs owner: win over the header', () => {
    expect(fanoutOwners(mail('→ DSP: x', ['owner:guardian']), known, policy, 'COS')).toEqual(['GUARDIAN']);
  });
  test('not an addressing header: an unknown name · no colon · arrow past the first line · only the actor or sender', () => {
    expect(fanoutOwners(mail('A → B·DSP: flow'), known, policy, 'COS')).toEqual([]);
    expect(fanoutOwners(mail('queue → DSP then done'), known, policy, 'COS')).toEqual([]);
    expect(fanoutOwners(mail('보고\n→ DSP: 둘째 줄'), known, policy, 'COS')).toEqual([]);
    expect(fanoutOwners(mail('→ COS·OP: self'), known, policy, 'COS')).toEqual([]);
  });
});

describe('prescription-mail fan-out door', () => {
  const m = { id: 7, from: 'OP', body: '→ DSP·GUARDIAN: 공급', refs: [] as string[] };
  test('one unknown owner ref = no fan-out at all', () => {
    expect(fanoutOwners({ ...m, refs: ['owner:DSP', 'owner:NOBODY'] }, known, policy, 'COS')).toEqual([]);
  });
  test('a failed owner row = retry (no reply) · the retry reuses the written rows by key', () => {
    const written = new Map<string, number>(); let fail = true; let next = 100;
    const store = { appendWithProvenance: (row: { to: string }, key: string) => {
      if (row.to === 'GUARDIAN' && fail) throw new Error('database is locked');
      if (!written.has(key)) written.set(key, next++);
      return { id: written.get(key)! };
    } };
    const first = fanoutDoor(store as never, 'COS', m, known, policy, now)!;
    expect(first.retry).toBe(true);
    fail = false;
    const second = fanoutDoor(store as never, 'COS', m, known, policy, now)!;
    expect(second.retry).toBeUndefined();
    expect(second.rows).toEqual([{ to: 'DSP', id: 100 }, { to: 'GUARDIAN', id: 101 }]);
  });
});
