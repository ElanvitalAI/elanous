import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { organId } from '../../loop-agent/organ-id.js';
import { MsgStore } from '../../msg/msg-store.js';
import { observePrescription, openPrescription, prescriptionFile, readPrescriptions } from './cos-prescriptions.js';

test('COS persists fulfillment and does not escalate a verified prescription', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-prescription-'));
  const mail = new MsgStore(join(root, 'messages.db'));
  try {
    const file = prescriptionFile(root);
    openPrescription(file, { id: 'P1', owner: 'TRAIN-MANAGER', deputy: 'JUDGE-BUTLER', dueAt: '2026-12-08T01:00:00.000Z', verify: 'landing count >= 1' }, new Date('2026-12-08T00:00:00Z'));
    const verified = observePrescription(file, 'P1', { fulfilled: true, result: 'landing count = 1' }, new Date('2026-12-08T02:00:00Z'), mail);
    expect([verified.status, verified.missed, readPrescriptions(file).length]).toEqual(['verified', 0, 1]);
    observePrescription(file, 'P1', { fulfilled: false, result: 'landing count = 0' }, new Date('2026-12-08T03:00:00Z'), mail);
    expect(mail.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});

test('two missed checks hand to deputy; third makes one OP card even after later checks', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-prescription-'));
  const mail = new MsgStore(join(root, 'messages.db'));
  try {
    const file = prescriptionFile(root);
    openPrescription(file, { id: 'P2', owner: 'TRAIN-MANAGER', deputy: 'JUDGE-BUTLER', dueAt: '2026-12-08T01:00:00.000Z', verify: 'landing count >= 1' }, new Date('2026-12-08T00:00:00Z'));
    const miss = (hour: number) => observePrescription(file, 'P2', { fulfilled: false, result: 'landing count = 0' }, new Date(`2026-12-08T0${hour}:00:00Z`), mail);
    expect(miss(2).status).toBe('ongoing');
    expect([miss(3).status, readPrescriptions(file)[0]?.missed]).toEqual(['handed', 2]);
    expect(miss(4).missed).toBe(3);
    miss(5);
    expect((mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>).map(row => row.recipient)).toEqual(['TRAIN-MANAGER', organId('JUDGE-BUTLER'), 'OP']);
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});

test('in-deadline observations (before and at exact dueAt) produce zero escalations; dueAt + 1ms escalates once', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-prescription-'));
  const mail = new MsgStore(join(root, 'messages.db'));
  try {
    const file = prescriptionFile(root);
    const openedAt = new Date('2026-12-08T00:00:00.000Z');
    const dueAt = new Date('2026-12-08T01:00:00.000Z');
    openPrescription(file, { id: 'P3', owner: 'TRAIN-MANAGER', deputy: 'TC', dueAt: dueAt.toISOString(), verify: 'landing count >= 1' }, openedAt);
    const early = observePrescription(file, 'P3', { fulfilled: false, result: 'landing count = 0' }, new Date(dueAt.getTime() - 1), mail);
    const onDue = observePrescription(file, 'P3', { fulfilled: false, result: 'landing count = 0' }, dueAt, mail);
    const onDueRepeat = observePrescription(file, 'P3', { fulfilled: false, result: 'landing count = 0' }, dueAt, mail);
    expect([early.status, early.missed, onDue.status, onDue.missed, onDueRepeat.status, onDueRepeat.missed]).toEqual(['open', 0, 'open', 0, 'open', 0]);
    expect(mail.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
    expect(readPrescriptions(file)).toHaveLength(1);
    const overdue = observePrescription(file, 'P3', { fulfilled: false, result: 'landing count = 0' }, new Date(dueAt.getTime() + 1), mail);
    expect([overdue.status, overdue.missed]).toEqual(['ongoing', 1]);
    expect((mail.db.query('SELECT recipient FROM msg_messages ORDER BY id').all() as Array<{ recipient: string }>).map(row => row.recipient)).toEqual(['TRAIN-MANAGER']);
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});

test('invalid clock or corrupted deadline is refused instead of silently escalating or returning zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-prescription-'));
  const mail = new MsgStore(join(root, 'messages.db'));
  try {
    const file = prescriptionFile(root);
    openPrescription(file, { id: 'P4', owner: 'TRAIN-MANAGER', deputy: 'TC', dueAt: '2026-12-08T01:00:00.000Z', verify: 'landing count >= 1' }, new Date('2026-12-08T00:00:00.000Z'));
    expect(() => observePrescription(file, 'P4', { fulfilled: false, result: 'landing count = 0' }, new Date('not-a-date'), mail)).toThrow('valid clock');
    expect(mail.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a non-string observation result is refused without writing a message or ledger row', () => {
  const root = mkdtempSync(join(tmpdir(), 'cos-prescription-'));
  const mail = new MsgStore(join(root, 'messages.db'));
  try {
    const file = prescriptionFile(root);
    openPrescription(file, { id: 'P5', owner: 'TRAIN-MANAGER', deputy: 'TC', dueAt: '2026-12-08T01:00:00.000Z', verify: 'landing count >= 1' }, new Date('2026-12-08T00:00:00.000Z'));
    expect(() => observePrescription(file, 'P5', { fulfilled: false, result: 0 as unknown as string }, new Date('2026-12-08T02:00:00.000Z'), mail)).toThrow('requires a result');
    expect(mail.db.query('SELECT count(*) AS n FROM msg_messages').get()).toEqual({ n: 0 });
    expect(readPrescriptions(file)).toHaveLength(1);
  } finally { mail.close(); rmSync(root, { recursive: true, force: true }); }
});
