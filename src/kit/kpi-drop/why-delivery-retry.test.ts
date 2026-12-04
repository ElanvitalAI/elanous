import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { postIncidentMail } from '../incident/live.js';
import { parseKpiWhyPolicyText, whyCardKey, type WhyCardRow } from './why.js';
import { readWhyCards, readWhyReplies, syncKpiWhy, writeWhyCards, type WhyMailPort } from './why-live.js';

const policy = parseKpiWhyPolicyText(`why:
  reply_deadline_min: 15
  op_escalate_after_min: 15
  repeat_cause_cells: 3
  first_why_within_min: 30
  snapshot_ledger: snapshots/why.jsonl`);
const now = new Date('2026-12-02T12:47:00Z');
const since = '2026-12-02T12:32:00Z';
const card = (incident: string, cause: string | null = null): WhyCardRow => ({
  key: whyCardKey(incident), incident, to: 'OP', stage: null, askedAt: '2026-12-02T12:31:00Z',
  answeredAt: cause ? '2026-12-02T12:35:00Z' : null, cause, escalatedAt: null, recoveredAt: null, upstreamDrafted: null, mailId: 101,
});
let dir: string; let store: MsgStore;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'why-retry-')); store = new MsgStore(join(dir, 'mail.db')); });
afterEach(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
const actual: WhyMailPort = (input) => postIncidentMail(store, input);
const common = () => ({ policy, map: null, situation: null, answers: [], targets: { landsPerH: 20, greensPerH: 10 },
  rows: [{ at: '2026-12-02T12:00:00Z', lands: 7, greens: 7 }, { at: '2026-12-02T12:30:00Z', lands: 5, greens: 7 }],
});

test('ask retries after failed return and accepts a previously posted deduped mail', () => {
  let calls = 0;
  const mail: WhyMailPort = (input) => { calls++; if (calls === 1) { actual(input); return null; } return actual(input); };
  const deps = { ...common(), kpiOpen: { open: true, since }, mail };
  expect(syncKpiWhy(dir, now, deps)).toBe('none');
  expect(readWhyCards(dir, policy)).toHaveLength(0);
  expect(syncKpiWhy(dir, now, deps)).toBe('asked');
  // Source: src/kit/kpi-drop/why-live.ts requires a positive delivered mail ID.
  const invalidMailId = 0;
  expect(readWhyCards(dir, policy)[0]!.mailId).toBeGreaterThan(invalidMailId);
  expect(syncKpiWhy(dir, now, deps)).toBe('none');
  expect(calls).toBe(2);
  expect(store.list('OP', 0, 200, { includeAcked: true })).toHaveLength(1);
});

test('escalation retries thrown mail failure and does not duplicate success', () => {
  writeWhyCards(dir, policy, [card(since)]);
  let calls = 0;
  const mail: WhyMailPort = (input) => { if (++calls === 1) throw new Error('unavailable'); return actual(input); };
  const deps = { ...common(), kpiOpen: null, mail };
  expect(syncKpiWhy(dir, now, deps)).toBe('none');
  expect(readWhyCards(dir, policy)[0]!.escalatedAt).toBeNull();
  expect(syncKpiWhy(dir, now, deps)).toBe('escalated');
  expect(readWhyCards(dir, policy)[0]!.escalatedAt).toBe(now.toISOString());
  expect(syncKpiWhy(dir, now, deps)).toBe('none');
  expect(calls).toBe(2);
  expect(store.list('OP', 0, 200, { includeAcked: true })).toHaveLength(1);
});

test('upstream retries after answer is persisted, even when mail returned invalid id', () => {
  writeWhyCards(dir, policy, [card('2026-12-02T10:32:00Z', 'churn'), card('2026-12-02T11:32:00Z', 'churn'), card(since)]);
  let calls = 0;
  const mail: WhyMailPort = (input) => { if (++calls === 1) return { id: 0 }; return actual(input); };
  const deps = { ...common(), kpiOpen: null, mail };
  expect(syncKpiWhy(dir, now, { ...deps, answers: [{ at: now.toISOString(), from: 'OP', body: '원인 = churn\n행동 = fix\n근거 = test' }] })).toBe('recorded');
  expect(readWhyCards(dir, policy)[2]!.answeredAt).toBe(now.toISOString());
  expect(readWhyCards(dir, policy)[2]!.upstreamDrafted).toBeNull();
  expect(syncKpiWhy(dir, now, deps)).toBe('upstream');
  expect(readWhyCards(dir, policy)[2]!.upstreamDrafted).toBe('churn');
  expect(syncKpiWhy(dir, now, deps)).toBe('none');
  expect(calls).toBe(2);
  expect(store.list('OP', 0, 200, { includeAcked: true })).toHaveLength(1);
});

test('real store reads acknowledged replies beyond the first page', () => {
  const ask = store.post({ from: 'THROUGHPUT', to: 'OP', body: 'why?' });
  for (let i = 0; i < 205; i++) store.post({ from: 'OP', to: 'THROUGHPUT', body: `noise ${i}` }, { dedupe: false });
  const reply = store.post({ from: 'OP', to: 'THROUGHPUT', body: '원인 = churn\n행동 = fix\n근거 = test', replyTo: ask.id });
  store.ack('THROUGHPUT', reply.id);
  expect(readWhyReplies({ ...card(since), mailId: ask.id }, now, join(dir, 'mail.db'))).toEqual([
    { at: reply.createdAt, from: 'OP', body: reply.body },
  ]);
  expect(readWhyReplies({ ...card(since), mailId: null }, now, join(dir, 'mail.db'))).toBeNull();
});

test('a reply by someone other than the KPI owner is not accepted as the owner answer', () => {
  writeWhyCards(dir, policy, [card(since)]);
  const deps = { ...common(), kpiOpen: null, mail: actual,
    answers: [{ at: now.toISOString(), from: 'DSP', body: '원인 = churn\n행동 = fix\n근거 = test' }] };
  expect(syncKpiWhy(dir, now, deps)).toBe('escalated');
  expect(readWhyCards(dir, policy)[0]!.answeredAt).toBeNull();
});

test('each open card reads its own replies before escalating, and unreadable threads stay unknown', () => {
  const older = card('2026-12-02T10:32:00Z');
  const missing = card('2026-12-02T11:32:00Z');
  const newer = card(since);
  writeWhyCards(dir, policy, [older, missing, newer]);
  const seen: string[] = [];
  const deps = { ...common(), answers: undefined, kpiOpen: null, mail: actual,
    readAnswers: (c: WhyCardRow) => { seen.push(c.key); return c.key === older.key
      ? [{ at: now.toISOString(), from: 'OP', body: '원인 = churn\n행동 = fix\n근거 = test' }]
      : c.key === missing.key ? null : []; } };
  expect(syncKpiWhy(dir, now, deps)).toBe('escalated');
  expect(seen).toEqual([older.key, missing.key, newer.key]);
  const rows = readWhyCards(dir, policy);
  expect(rows[0]!.answeredAt).toBe(now.toISOString());
  expect(rows[0]!.escalatedAt).toBeNull();
  expect(rows[1]!.escalatedAt).toBeNull();
  expect(rows[2]!.escalatedAt).toBe(now.toISOString());
  expect(store.list('OP', 0, 200, { includeAcked: true })).toHaveLength(1);
});
