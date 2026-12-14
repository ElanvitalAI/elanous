// GUARDIAN-HAND-SLA-ENV (0.4.5 P1) — guardian direct fact-based self-answer + SLA handoff to awake owner TC (0 OP beacon cards).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { handClosedOn, readHandMail } from '../../msg/hand-raise-ladder.js';
import type { WorldEntry } from '../../guardian-agent/world.js';
import { BUILTIN_HAND_ROUTES_FILE, readHandRoutes } from './hand-routes.js';
import { answerEnvHandFromFacts, reconcileGuardianEnvHands, type GuardianEnvFacts } from './env-hand-answer.js';
import { routeAtEntrance, type EntranceEnvelope } from './entrance.js';
import { loadQuestionPolicy } from './question-policy.js';
import { readMailQuestions } from '../qa-ledger/ledger-live.js';
import { mailRows } from '../qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../qa-ledger/policy.js';

test('HAND prerequisite question to TC gets the delegated policy door; unrelated and urgent mail stays addressed', async () => {
  const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionPolicy: loadQuestionPolicy(), questionLedgerDir: null, questionJev: null };
  const make = (over: Partial<EntranceEnvelope> = {}): EntranceEnvelope => ({ from: 'HAND-20', to: 'TC', kind: 'question', body: 'May I open a prerequisite?', refs: ['cause:missing-prereq-cell'], ...over });
  const mail = make();
  const moves = await routeAtEntrance(mail, options);
  expect(moves).toEqual([expect.objectContaining({ kind: 'policy-batch', to: 'TC', into: 'COS', owner: 'HAND-20', rule: 'hand-coordinator-open-prerequisite', door: 'eln release checklist add <id> <title>' })]);
  expect(mail.refs).toContain('policy-answer:hand-coordinator-open-prerequisite');
  expect(mail.body).toContain('delegated authority');
  for (const over of [{ refs: ['cause:unknown'] }, { priority: 1 }, { from: 'OP' }, { replyTo: 42 }]) {
    const control = make(over);
    const original = structuredClone(control);
    expect(await routeAtEntrance(control, options)).toEqual([]);
    expect(control).toEqual(original);
  }
});

test('QA-UP-MAIL-QUESTION-HAND-HAND-AGY-F4A473: HAND question to an agy hand gets the peer self-service door; unmatched stays addressed', async () => {
  const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionPolicy: loadQuestionPolicy(), questionLedgerDir: null, questionJev: null };
  const make = (over: Partial<EntranceEnvelope> = {}): EntranceEnvelope => ({ from: 'HAND-20', to: 'HAND-AGY-3', kind: 'question', body: 'Who can open the prerequisite?', refs: ['cause:missing-prereq-cell'], ...over });
  const mail = make();
  expect(await routeAtEntrance(mail, options)).toEqual([expect.objectContaining({ kind: 'policy-batch', to: 'HAND-AGY-3', into: 'COS', owner: 'HAND-20', rule: 'peer-open-prerequisite', door: 'eln release checklist add <id> <title>' })]);
  expect(mail.refs).toContain('policy-answer:peer-open-prerequisite');
  expect(await routeAtEntrance(make({ to: 'HAND-21' }), options)).toEqual([expect.objectContaining({ kind: 'policy-batch', to: 'HAND-21', into: 'COS', rule: 'peer-open-prerequisite' })]);
  const owner = make({ to: 'HAND-AGY-4', refs: ['cause:coordinator-owned-pool-empty'] });
  expect(await routeAtEntrance(owner, options)).toEqual([expect.objectContaining({ kind: 'policy-batch', to: 'HAND-AGY-4', rule: 'peer-cell-owner-lookup', door: 'eln work who <cell>' })]);
  for (const over of [{ refs: ['cause:unknown'] }, { priority: 1 }, { replyTo: 42 }, { from: 'OP' }, { to: 'HAND-CC-2' }, { from: 'HAND-AGY-3', to: 'HAND-20' }]) {
    const control = make(over);
    const original = structuredClone(control);
    expect(await routeAtEntrance(control, options)).toEqual([]);
    expect(control).toEqual(original);
  }
});

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const makeStore = (): MsgStore => {
  const dir = mkdtempSync(join(tmpdir(), 'guardian-env-hand-'));
  dirs.push(dir);
  return new MsgStore(join(dir, 'messages.db'));
};

test('QA ledger compares a nonempty same-window HAND→TC sample and separately counts rerouted questions', async () => {
  const policy = readQaRetroPolicy();
  const stores = [makeStore(), makeStore()];
  const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionLedgerDir: null, questionJev: null };
  try {
    for (const [index, store] of stores.entries()) {
      for (const ref of ['cause:missing-prereq-cell', 'cause:missing-subcell', 'cause:unknown']) {
        const envelope: EntranceEnvelope = { from: 'HAND-20', to: 'TC', kind: 'question', body: 'Where is the next door?', refs: [ref] };
        await routeAtEntrance(envelope, { ...options, questionPolicy: index === 0 ? null : loadQuestionPolicy() });
        const posted = store.append({ from: envelope.from, to: envelope.to, body: envelope.body, refs: envelope.refs, kind: 'question' });
        if (ref === 'cause:unknown') store.append({ from: 'TC', to: 'HAND-20', kind: 'reply', replyTo: posted.id, body: 'Proceed via the owner.' });
      }
    }
    const until = new Date(Date.now() + 60_000).toISOString();
    const since = new Date(Date.now() - 4 * 60 * 60_000).toISOString();
    const rows = stores.map(store => mailRows(readMailQuestions(store, since, until, policy.ledger.mail, { machines: new Set() }), { cos: policy.ledger.cos, docPrefixes: policy.ledger.docPrefixes, machines: new Set() }));
    const target = rows.map(part => part.filter(row => row.cause === 'mail:question:HAND→TC'));
    expect(target.map(part => [part.length, part.filter(row => row.unanswered || row.closedWithout).length])).toEqual([[3, 2], [1, 0]]);
    expect(rows[1]!.filter(row => row.cause === 'mail:question:HAND→COS').length).toBe(2);
  } finally { for (const store of stores) store.close(); }
});

test('QA-UP-MAIL-QUESTION-HAND-HAND-AGY-F4A473: same-window HAND→HAND-AGY unanswered share drops below half', async () => {
  const policy = readQaRetroPolicy();
  const stores = [makeStore(), makeStore()];
  const options = { classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true, questionLedgerDir: null, questionJev: null };
  const asks: ReadonlyArray<readonly [string, string, boolean]> = [
    ['HAND-AGY-3', 'cause:missing-prereq-cell', false],
    ['HAND-AGY-3', 'cause:missing-subcell', false],
    ['HAND-AGY-4', 'cause:coordinator-owned-pool-empty', false],
    ['HAND-AGY-3', 'cause:unknown', true],
    ['HAND-AGY-4', 'cause:unknown', true],
  ];
  try {
    for (const [index, store] of stores.entries()) {
      for (const [to, ref, answered] of asks) {
        const envelope: EntranceEnvelope = { from: 'HAND-20', to, kind: 'question', body: 'Who unblocks this?', refs: [ref] };
        await routeAtEntrance(envelope, { ...options, questionPolicy: index === 0 ? null : loadQuestionPolicy() });
        const posted = store.append({ from: envelope.from, to: envelope.to, body: envelope.body, refs: envelope.refs, kind: 'question' });
        if (answered) store.append({ from: to, to: 'HAND-20', kind: 'reply', replyTo: posted.id, body: 'Done.' });
      }
    }
    const until = new Date(Date.now() + 60_000).toISOString();
    const since = new Date(Date.now() - 4 * 60 * 60_000).toISOString();
    const rows = stores.map(store => mailRows(readMailQuestions(store, since, until, policy.ledger.mail, { machines: new Set() }), { cos: policy.ledger.cos, docPrefixes: policy.ledger.docPrefixes, machines: new Set() }));
    const target = rows.map(part => part.filter(row => row.cause === 'mail:question:HAND→HAND-AGY'));
    const counts = target.map(part => [part.length, part.filter(row => row.unanswered || row.closedWithout).length] as const);
    expect(counts).toEqual([[5, 3], [2, 0]]);
    expect(rows[1]!.filter(row => row.cause === 'mail:question:HAND→COS').length).toBe(3);
  } finally { for (const store of stores) store.close(); }
});

const ageMail = (store: MsgStore, id: number, nowMs: number, minutesAgo: number): void => {
  store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?')
    .run(new Date(nowMs - minutesAgo * 60_000).toISOString(), id);
};

const envHand = (
  block: string,
  reason: 'TOOL_DENIED' | 'PROVIDER_ERROR' | 'APPROVAL_PENDING',
  seat: string,
  body: string,
  extraRefs: readonly string[] = [],
) => ({
  from: seat,
  to: 'GUARDIAN',
  kind: 'request' as const,
  intent: 'decision' as const,
  needsAck: true,
  correlationId: block,
  refs: [`block:${block}`, `seat:${seat}`, `reason:${reason}`, ...extraRefs],
  body,
});

const sampleWorld: readonly WorldEntry[] = [
  { kind: 'account', id: 'codex:acct-alpha', owner: 'GUARDIAN', status: 'exhausted', lastSeen: null, facts: { used: 1, pack: 'openai-codex' } },
  { kind: 'account', id: 'codex:acct-beta', owner: 'GUARDIAN', status: 'ok', lastSeen: null, facts: { used: 0.25, pack: 'openai-codex' } },
  { kind: 'credential', id: 'codex:acct-alpha', owner: 'GUARDIAN', status: 'stale', lastSeen: null, facts: { connected: true } },
  { kind: 'host', id: 'host-a', owner: 'GUARDIAN', status: 'ok', lastSeen: null, facts: { ratio: 0.2 } },
];

describe('GUARDIAN-HAND-SLA-ENV direct fact answer + loopHands SLA handoff', () => {
  test('answers all 3 env reasons directly when guardian holds matching facts (closes inside 10 min, 0 OP beacon)', () => {
    const store = makeStore();
    const nowMs = Date.UTC(2026, 10, 28, 3, 10, 0);
    const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
    try {
      const mCred = store.append(envHand('blk-cred', 'TOOL_DENIED', 'WK-01', '[✋ NEED HUMAN · WK-01] codex:acct-alpha oauth credential denied'));
      const mQuota = store.append(envHand('blk-quota', 'PROVIDER_ERROR', 'WK-02', '[✋ NEED HUMAN · WK-02] openai-codex quota 429 provider error'));
      const mAppr = store.append(envHand('blk-appr', 'APPROVAL_PENDING', 'WK-03', '[✋ NEED HUMAN · WK-03] approval pending for blk-appr', ['approval:blk-appr']));
      ageMail(store, mCred.id, nowMs, 2);
      ageMail(store, mQuota.id, nowMs, 3);
      ageMail(store, mAppr.id, nowMs, 4);

      const facts: GuardianEnvFacts = {
        world: sampleWorld,
        routes: { accounts: {}, providers: { 'openai-codex': ['acct-beta'] } },
        approvals: [{ key: 'blk-appr', status: 'approved', ref: 'decision:dec-101', detail: 'OP approved bounded run' }],
      };

      const res = reconcileGuardianEnvHands(store, { nowMs, table, facts, parentOf: () => 'OP' });
      expect(res.answered).toHaveLength(3);
      expect(res.answered.map((a) => [a.reason, a.factKind, a.action])).toEqual([
        ['TOOL_DENIED', 'credential', 'resolve'],
        ['PROVIDER_ERROR', 'quota', 'resolve'],
        ['APPROVAL_PENDING', 'approval', 'resolve'],
      ]);
      expect(res.sla.moved).toEqual([]);
      expect(res.beaconCards).toBe(0);

      for (const m of [mCred, mQuota, mAppr]) {
        expect(handClosedOn(store, readHandMail(store, m.id)!)).toBe('resolved');
      }

      // Idempotent on second tick: nothing double-posted
      const second = reconcileGuardianEnvHands(store, { nowMs: nowMs + 60_000, table, facts, parentOf: () => 'OP' });
      expect(second.answered).toEqual([]);
      expect(second.sla.moved).toEqual([]);
      expect(second.beaconCards).toBe(0);
    } finally { store.close(); }
  });

  test('hands off unanswerable env reasons past SLA to TC via hand-routes.yaml loopHands (0 OP beacon cards)', () => {
    const store = makeStore();
    const nowMs = Date.UTC(2026, 10, 28, 3, 20, 0);
    const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
    try {
      const m1 = store.append(envHand('blk-tool-sandbox', 'TOOL_DENIED', 'WK-04', '[✋ NEED HUMAN · WK-04] sandbox bash tool denied by policy'));
      const m2 = store.append(envHand('blk-prov-empty', 'PROVIDER_ERROR', 'WK-05', '[✋ NEED HUMAN · WK-05] provider 502 error'));
      const m3 = store.append(envHand('blk-appr-none', 'APPROVAL_PENDING', 'WK-06', '[✋ NEED HUMAN · WK-06] waiting on unknown external approval'));
      ageMail(store, m1.id, nowMs, 11);
      ageMail(store, m2.id, nowMs, 12);
      ageMail(store, m3.id, nowMs, 13);

      const res = reconcileGuardianEnvHands(store, { nowMs, table, facts: { world: [] }, parentOf: () => 'OP' });
      expect(res.answered).toEqual([]);
      expect(res.beaconCards).toBe(0);
      expect(res.sla.moved.map((m) => [m.msgId, m.reason, m.to])).toEqual([
        [m1.id, 'TOOL_DENIED', 'TC'],
        [m2.id, 'PROVIDER_ERROR', 'TC'],
        [m3.id, 'APPROVAL_PENDING', 'TC'],
      ]);
      for (const m of [m1, m2, m3]) {
        expect(handClosedOn(store, readHandMail(store, m.id)!)).toBe('escalated');
      }
    } finally { store.close(); }
  });

  test('#199671 and #199748 live shapes close within 10 min (direct fact or SLA boundary handoff to TC) with 0 OP beacon', () => {
    const store = makeStore();
    const t0 = Date.UTC(2026, 10, 28, 3, 0, 0);
    const table = readHandRoutes([BUILTIN_HAND_ROUTES_FILE]);
    try {
      // #199671 shape: OP-pool seat → GUARDIAN PROVIDER_ERROR (previously sat 42 min)
      const h199671 = store.append(envHand('blk-199671', 'PROVIDER_ERROR', 'POOL-1', '[✋ NEED HUMAN · POOL-1] codex provider error 429 quota'));
      // #199748 shape: OP-pool seat → GUARDIAN TOOL_DENIED (previously sat 32 min)
      const h199748 = store.append(envHand('blk-199748', 'TOOL_DENIED', 'POOL-2', '[✋ NEED HUMAN · POOL-2] sandbox write tool denied'));
      ageMail(store, h199671.id, t0, 0);
      ageMail(store, h199748.id, t0, 0);

      // Tick at t+2m: guardian directly answers #199671 from quota facts; #199748 has no matching sandbox fact so waits until SLA
      const r2 = reconcileGuardianEnvHands(store, {
        nowMs: t0 + 2 * 60_000,
        table,
        facts: { world: sampleWorld, routes: { accounts: {}, providers: { 'openai-codex': ['acct-beta'] } } },
        parentOf: () => 'OP',
      });
      expect(r2.answered.map((a) => a.msgId)).toEqual([h199671.id]);
      expect(r2.answered[0]!.waitedMin).toBeLessThanOrEqual(10);
      expect(r2.sla.moved).toEqual([]);
      expect(r2.beaconCards).toBe(0);

      // Tick at t+10m: #199748 crosses SLA (10 min) → handed off to awake owner TC, never 32 min, 0 OP beacon
      const r10 = reconcileGuardianEnvHands(store, {
        nowMs: t0 + 10 * 60_000,
        table,
        facts: { world: sampleWorld },
        parentOf: () => 'OP',
      });
      expect(r10.sla.moved.map((m) => [m.msgId, m.to, m.waitedMin])).toEqual([[h199748.id, 'TC', 10]]);
      expect(r10.beaconCards).toBe(0);
      expect(handClosedOn(store, readHandMail(store, h199671.id)!)).toBe('resolved');
      expect(handClosedOn(store, readHandMail(store, h199748.id)!)).toBe('escalated');
    } finally { store.close(); }
  });

  test('APPROVAL_PENDING denied rejects cleanly; pending-owner requires both owner and deadline (BEACON-LADDER ②)', () => {
    const denied = answerEnvHandFromFacts(
      { id: 1, reason: 'APPROVAL_PENDING', body: 'approval blk-d', refs: ['block:blk-d'], blockedSeat: 'WK-01', blockId: 'blk-d' },
      { world: [], approvals: [{ key: 'blk-d', status: 'denied', ref: 'decision:d1', detail: 'budget cap' }] },
    );
    expect(denied?.action).toBe('reject');

    const incompletePending = answerEnvHandFromFacts(
      { id: 2, reason: 'APPROVAL_PENDING', body: 'approval blk-p', refs: ['block:blk-p'], blockedSeat: 'WK-01', blockId: 'blk-p' },
      { world: [], approvals: [{ key: 'blk-p', status: 'pending-owner', ref: 'decision:d2', detail: 'waiting' }] },
    );
    expect(incompletePending).toBeNull();

    const deadlineIso = new Date(Date.UTC(2026, 10, 28, 3, 30, 0)).toISOString();
    const completePending = answerEnvHandFromFacts(
      { id: 3, reason: 'APPROVAL_PENDING', body: 'approval blk-p2', refs: ['block:blk-p2'], blockedSeat: 'WK-01', blockId: 'blk-p2' },
      { world: [], approvals: [{ key: 'blk-p2', status: 'pending-owner', ref: 'decision:d3', owner: 'OP', deadline: deadlineIso, detail: 'queued' }] },
    );
    expect(completePending).toMatchObject({ action: 'resolve', owner: 'OP', deadline: deadlineIso });
  });
});
