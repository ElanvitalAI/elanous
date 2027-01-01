import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { MsgStore } from '../../msg/msg-store.js';
import { failures } from '../failure-inbox/index.js';
import { liveIncidentIo, postIncidentMail } from '../incident/live.js';
import { raise, readIncidents } from '../incident/index.js';
import { readIntake, recordIntake } from './live.js';
import { infoResponseNotice } from './info-response-fixture.js';

test('the shared informational notice keeps its required thread', () => {
  expect(infoResponseNotice.threadRef).toBe('incident:unmapped-info');
});

function ownerlessRequest(root: string, store: MsgStore, id: string, at: number) {
  const row = recordIntake(root, { id, at, source: 'bus', sender: 'WATCH', kind: 'unmapped-ownerless', body: 'Needs an owner', actionRequired: true });
  if (!row) throw new Error('Intake failed');
  postIncidentMail(store, { key: id, from: 'WATCH', to: 'ORG-SENSOR', body: 'Needs an owner', meta: { incidentKey: id } });
  return row;
}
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

test('an unmapped OP-owned readback stays with OP', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-op-readback-'));
  try {
    const recipients: string[] = [];
    const io = liveIncidentIo(root, (_key, to) => recipients.push(to));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'readback:wake:C1', body: 'Readback failed',
      dedupeKey: 'op-readback-c1', mailKind: 'request', actionRequired: true, threadRef: 'incident:readback:wake:C1' });
    expect(recipients).toEqual(['OP']);
    expect(readIntake(root)[0]).toMatchObject({ owner: 'OP', decision: 'op' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ownerless intake detects missing and late sensor replies, not delivery receipts', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-sensor-response-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  const start = new Date('2026-12-14T00:00:00Z');
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, meta }), { now: () => start });
    if (!io?.notify) throw new Error('Incident policy unavailable');
    for (const id of ['missing', 'late', 'timely']) io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: `unmapped-${id}`, body: id, dedupeKey: `sensor-${id}`, mailKind: 'event', actionRequired: false, threadRef: `incident:unmapped-${id}` });
    const rows = readIntake(root);
    expect(rows.map(r => [r.reason, r.owner, typeof r.due])).toEqual([['ownerless', 'ORG-SENSOR', 'number'], ['ownerless', 'ORG-SENSOR', 'number'], ['ownerless', 'ORG-SENSOR', 'number']]);
    const due = rows[0]!.due!;
    const reply = (id: string, at: number) => {
      const mail = store.findByProvenanceKey(`sensor-${id}`)!;
      const response = store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: `response ${id}`, replyTo: mail.id });
      store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(new Date(at).toISOString(), response.id);
    };
    reply('timely', due - 1);
    reply('late', due + 1);
    expect(runCapacitySupervisor(root, 'verify', due + 2).missing).toBe(2);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('informational sensor replies reject unknown and failed results before accepting a timely answer', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-info-invalid-'));
  const start = Date.now();
  let clock = start;
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, meta }), { now: () => new Date(start) });
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-info-invalid', body: 'Check', dedupeKey: 'info-invalid', mailKind: 'event', actionRequired: false, threadRef: 'incident:unmapped-info-invalid' });
    const row = readIntake(root)[0]!;
    if (row.due === undefined) throw new Error('Missing SLA');
    const request = store.findByProvenanceKey('info-invalid')!;
    clock = row.due - 1;
    store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: 'unknown', replyTo: request.id });
    store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: 'failed', replyTo: request.id, result: { state: 'failed' } });
    expect(runCapacitySupervisor(root, 'verify', row.due).missing).toBe(1);
    store.append({ from: 'ORG-SENSOR', to: 'PULSE', body: 'Investigating', replyTo: request.id });
    expect(runCapacitySupervisor(root, 'verify', row.due).missing).toBe(0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an overdue informational ownerless notice produces one sensor response card on retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-sensor-card-'));
  const store = new MsgStore(join(root, 'msg', 'messages.db'));
  try {
    const start = new Date('2026-12-14T00:00:00Z');
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'PULSE', to, body, meta }), { now: () => start });
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-card', body: 'Check', dedupeKey: 'sensor-card', mailKind: 'event', actionRequired: false, threadRef: 'incident:unmapped-card' });
    const row = readIntake(root)[0]!;
    if (row.due === undefined) throw new Error('Missing SLA');
    expect(runCapacitySupervisor(root, 'card', row.due - 1).cards).toBe(0);
    expect(runCapacitySupervisor(root, 'card', row.due).cards).toBe(1);
    expect(runCapacitySupervisor(root, 'card', row.due).cards).toBe(0);
    expect(store.list('OP').map(message => message.body)).toEqual(['ORG-SENSOR missed the response deadline for sensor-card: Check']);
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

test('a timely first response satisfies ownerless SLA without resolving the incident', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-first-response-'));
  const now = Date.now();
  let clock = now;
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const io = liveIncidentIo(root, () => {}, { intake: false });
    if (!io) throw new Error('Incident policy unavailable');
    raise(io, { key: 'readback:wake:open', owner: 'OP', by: 'WATCH', detail: 'Still open' }, new Date(now));
    const row = ownerlessRequest(root, store, 'first-response', now);
    const request = store.list('ORG-SENSOR')[0]!;
    expect(runCapacitySupervisor(root, 'verify', row.due!).missing).toBe(1);
    clock = row.due!;
    store.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'fact', body: 'Investigating the missing owner', replyTo: request.id });
    expect(runCapacitySupervisor(root, 'verify', row.due!).missing).toBe(0);
    expect(readIncidents(io)[0]?.state).toBe('detected');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('ownerless intake rejects empty, unknown and failed responses', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-response-'));
  const now = Date.now();
  let clock = now;
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(now), intake: false });
    if (!io) throw new Error('Incident policy unavailable');
    raise(io, { key: 'readback:wake:HAND-TEST', owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, new Date(now));
    const row = ownerlessRequest(root, store, 'ownerless-hand-test', now);
    expect([row.reason, row.owner]).toEqual(['ownerless', 'ORG-SENSOR']);
    const request = store.list('ORG-SENSOR')[0]!;
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'unknown', replyTo: request.id });
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'failed', replyTo: request.id, result: { state: 'failed' } });
    store.append({ from: 'WATCH', to: 'ORG-SENSOR', kind: 'reply', body: 'done', replyTo: request.id, result: { state: 'done' } });
    const refs = ['hand-owner:GUARDIAN', `hand-deadline:${new Date(row.due! + 60_000).toISOString()}`];
    store.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide', body: 'unknown', replyTo: request.id, refs });
    store.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide', body: 'failed to assign', replyTo: request.id, refs, result: { state: 'failed' } });
    store.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide', body: 'assigned', replyTo: request.id, refs: ['hand-owner:UNKNOWN', 'hand-deadline:invalid'] });
    expect(runCapacitySupervisor(root, 'verify', row.due!).missing).toBe(1);
    expect(readIncidents(io)[0]?.state).toBe('detected');
    clock = row.due! + 1;
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'late', replyTo: request.id, result: { state: 'done' } });
    expect(runCapacitySupervisor(root, 'verify', clock).missing).toBe(1);
    clock = row.due!;
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', body: 'handled', replyTo: request.id, result: { state: 'done' } });
    expect(runCapacitySupervisor(root, 'card', clock).missing).toBe(0);
    expect(runCapacitySupervisor(root, 'card', clock).cards).toBe(0);
    expect(readIncidents(io)[0]?.state).toBe('detected');
    expect(failures(root).filter(f => f.by === 'COS')).toHaveLength(0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a first response meets the sensor deadline without resolving the incident', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-info-response-'));
  const now = Date.now();
  let clock = now;
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(now) });
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unmapped-info', body: 'Information', dedupeKey: 'unmapped-info', mailKind: 'event', actionRequired: false, threadRef: 'incident:unmapped-info' });
    const row = readIntake(root)[0]!;
    const request = store.list('ORG-SENSOR')[0]!;
    store.append({ from: 'ORG-SENSOR', to: 'WATCH', body: 'Investigating', replyTo: request.id });
    expect(runCapacitySupervisor(root, 'verify', row.due!).missing).toBe(0);
    clock = row.due! + 1;
    expect(runCapacitySupervisor(root, 'verify', clock).missing).toBe(0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

test('an ownerless response can record completion or an explicit owner assignment without closing the incident', () => {
  for (const response of ['receipt', 'assignment'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'cos-owner-response-'));
    const now = Date.now();
    let clock = now + 1;
    const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
    try {
      const io = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'WATCH', to, body, meta }), { now: () => new Date(now), intake: false });
      if (!io) throw new Error('Incident policy unavailable');
      raise(io, { key: `readback:wake:${response}`, owner: 'OP', coordinator: 'OP', by: 'WATCH', detail: 'Readback failed', actionRequired: true }, new Date(now));
      const row = ownerlessRequest(root, store, `ownerless-${response}`, now);
      const request = store.list('ORG-SENSOR')[0]!;
      expect([row.reason, row.owner]).toEqual(['ownerless', 'ORG-SENSOR']);
      if (response === 'receipt') {
        expect(store.recordReceipt({ messageId: request.id, recipient: 'ORG-SENSOR', state: 'done', source: 'cli', evidence: 'Handled ownerless intake' }).recorded).toBe(true);
      } else {
        const assignment = { from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide' as const, body: 'GUARDIAN will own this readback', replyTo: request.id,
          refs: ['hand-owner:GUARDIAN', `hand-deadline:${new Date(row.due! + 60_000).toISOString()}`] };
        clock = row.due! + 1;
        store.post(assignment);
        expect(runCapacitySupervisor(root, 'verify', clock).missing).toBe(1);
        clock = row.due!;
        store.post(assignment);
      }
      expect(runCapacitySupervisor(root, 'card', row.due!).missing).toBe(0);
      expect(readIncidents(io)[0]?.state).toBe('detected');
      expect(failures(root).filter(f => f.by === 'COS')).toHaveLength(0);
    } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
  }
});

test('an unmapped OP incident remains with OP', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-ownerless-'));
  try {
    const sent: string[] = [];
    const io = liveIncidentIo(root, (_key, to) => sent.push(to));
    if (!io?.notify) throw new Error('Incident policy unavailable');
    io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'no-such-incident-kind:x',
      body: 'Nobody owns this', dedupeKey: 'cos-ownerless', mailKind: 'event',
      actionRequired: false, threadRef: 'incident:no-such-incident-kind:x' });
    expect(readIntake(root)[0]).toMatchObject({ reason: 'incident-owner', owner: 'OP' });
    expect(sent).toEqual(['OP']);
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

test('an open PR incident with a running step is not reported as owner-sla before its new deadline', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-running-step-'));
  let clock = Date.UTC(2026, 11, 31, 20, 0, 0);
  const store = new MsgStore(join(root, 'msg', 'messages.db'), { now: () => new Date(clock) });
  try {
    const base = liveIncidentIo(root, (key, to, body, meta) => postIncidentMail(store, { key, from: 'LAND-GRAPH', to, body, ...(meta ? { meta } : {}) }), { now: () => new Date(clock) });
    if (!base) throw new Error('Incident policy unavailable');
    const { tick } = require('../incident/index.js') as typeof import('../incident/index.js');
    const io = {
      ...base,
      facts: { hostGone: () => null, kpiOk: () => null, readbackMet: () => null, prClosed: () => false },
      startNextStep: (_inc: unknown, rule: { stepOwner: string; step: string; stepClockMin: number }) => ({
        who: rule.stepOwner, kind: rule.step, deadlineAt: new Date(clock + rule.stepClockMin * 60_000).toISOString(),
      }),
    };
    raise(io, { key: 'pr-59639-baseline-failing-focused', owner: 'OP', severity: 'P1', detail: '#59639 baseline-failing-focused', by: 'LAND-GRAPH', actionRequired: true, evidence: { pr: 59639, head: '537877e68633' } }, new Date(clock));
    const [row] = readIntake(root);
    expect(row?.owner).toBe('TRAIN-MANAGER');
    clock = Math.max(row!.due!, clock + 61 * 60_000);
    tick(io, new Date(clock));
    expect(runCapacitySupervisor(root, 'card', clock + 1000)).toMatchObject({ missing: 0, cards: 0 });
    expect(failures(root).filter(f => f.by === 'COS')).toHaveLength(0);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
