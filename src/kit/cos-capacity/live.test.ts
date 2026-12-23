import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { MsgStore } from '../../msg/msg-store.js';
import { failures } from '../failure-inbox/index.js';
import { liveIncidentIo, postIncidentMail } from '../incident/live.js';
import { readIntake } from './live.js';
import { runCapacitySupervisor } from './supervisor.js';

test('an OP incident reaches the liaison owner and an overdue one becomes one repair goal, not a card for OP', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-incident-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, {
      key, from: 'PULSE', to, body, ...(meta ? { meta } : {}),
    }));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:cos-sim',
      body: 'Subject unavailable', dedupeKey: 'cos-sim-incident', mailKind: 'request',
      actionRequired: true, threadRef: 'incident:subject-lost:cos-sim' });
    expect(store.list('OP')).toHaveLength(0);
    expect(store.list('GUARDIAN')).toHaveLength(1);
    const [row] = readIntake(root);
    expect(row).toMatchObject({ decision: 'direct', owner: 'GUARDIAN', 'forwarded-from': 'OP' });
    if (row?.due === undefined) throw new Error('Missing SLA');
    expect(runCapacitySupervisor(root, 'verify', row.due - 1).missing).toBe(0);
    expect(runCapacitySupervisor(root, 'card', row.due).cards).toBe(1);
    expect(runCapacitySupervisor(root, 'card', row.due).cards).toBe(0);
    expect(store.list('OP')).toHaveLength(0);
    expect(failures(root).filter(f => f.by === 'COS').map(f => [f.ref, f.count])).toEqual([['owner-sla:GUARDIAN:subject-lost', 1]]);
    expect(store.list('GUARDIAN').filter(m => m.body.includes('missed the resolution deadline'))).toHaveLength(1);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unwritable intake path keeps the original incident recipient', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-fail-open-'));
  try {
    writeFileSync(join(root, 'cos'), 'not a directory');
    const recipients: string[] = [];
    const io = liveIncidentIo(root, (_key, to) => recipients.push(to));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:fail-open',
      body: 'Subject unavailable', dedupeKey: 'cos-fail-open', mailKind: 'event',
      actionRequired: false, threadRef: 'incident:subject-lost:fail-open' });
    expect(recipients).toEqual(['OP']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('distinct OP incidents reach the owner while a ladder escalation reaches OP', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-ladder-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, {
      key, from: 'PULSE', to, ...(meta ? { meta } : {}), body,
    }));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    const notice = {
      kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:ladder',
      body: 'Subject unavailable', dedupeKey: 'cos-ladder', mailKind: 'request',
      actionRequired: true, threadRef: 'incident:subject-lost:ladder',
    } as const;
    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const key of keys) {
      io.notify({ ...notice, key: `subject-lost:${key}`, dedupeKey: key });
    }
    io.notify({ ...notice, role: 'eln_op' });
    expect(store.list('GUARDIAN')).toHaveLength(keys.length);
    expect(store.list('OP')).toHaveLength(1);
    expect(readIntake(root).map(row => row.decision)).toEqual(keys.map(() => 'direct'));
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an ownerless OP incident routes to registered ORG-SENSOR', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-ownerless-'));
  try {
    const sent: string[] = [];
    const io = liveIncidentIo(root, (_key, to) => sent.push(to));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'no-such-incident-kind:x',
      body: 'Nobody owns this', dedupeKey: 'cos-ownerless', mailKind: 'event',
      actionRequired: false, threadRef: 'incident:no-such-incident-kind:x' });
    expect(readIntake(root)[0]).toMatchObject({ reason: 'ownerless', owner: 'ORG-SENSOR' });
    expect(sent).toEqual(['ORG-SENSOR']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('#43721 a re-detected incident inside the dedupe window still reaches its owner', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-redetect-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, {
      key, from: 'PULSE', to, body, ...(meta ? { meta } : {}),
    }));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    const notice = { kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:again',
      body: 'Subject unavailable', mailKind: 'request', actionRequired: true,
      threadRef: 'incident:subject-lost:again' } as const;
    io.notify({ ...notice, dedupeKey: 'incident:subject-lost:again:2026-12-07T01:00:00.000Z:0' });
    io.notify({ ...notice, dedupeKey: 'incident:subject-lost:again:2026-12-07T01:30:00.000Z:0' });
    expect(readIntake(root).map(row => row.decision)).toEqual(['direct', 'fold']);
    expect(store.list('GUARDIAN')).toHaveLength(2);
    expect(store.list('OP')).toHaveLength(0);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('#43721 replayed OP notices only forward to currently registered actors', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-replay-'));
  try {
    const sent: string[] = [];
    const io = liveIncidentIo(root, (_key, to) => sent.push(to));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    const notices = [
      { id: 'missing', owner: 'UNREGISTERED-ACTOR' },
      { id: 'registered', owner: 'GUARDIAN' },
    ];
    mkdirSync(join(root, 'cos'));
    writeFileSync(join(root, 'cos', 'intake.jsonl'), notices.map(row =>
      JSON.stringify({ ...row, decision: 'direct', reason: 'over-budget' })).join('\n'));
    for (const { id } of notices) {
      io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: id, body: 'Retry', dedupeKey: id,
        mailKind: 'event', actionRequired: false, threadRef: 'incident:' + id });
    }
    expect(sent).toEqual(['OP', 'GUARDIAN']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a valid ledger without a final newline remains readable after an incident arrives', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-no-newline-'));
  try {
    mkdirSync(join(root, 'cos'));
    writeFileSync(join(root, 'cos', 'intake.jsonl'), '{"id":"old"}');
    const io = liveIncidentIo(root, () => {});
    if (!io?.notify) throw new Error('Incident policy unavailable');
    const notice = { kind: 'mail', to: 'OP', role: 'owner', key: 'subject-lost:new', body: 'New incident',
      dedupeKey: 'new', mailKind: 'event', actionRequired: false, threadRef: 'incident:subject-lost:new' } as const;
    io.notify(notice);
    io.notify(notice);
    expect(readIntake(root).map(row => row.id)).toEqual(['old', 'new']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
