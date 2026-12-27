import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { episodeOf, type FleetVerdict } from '../fleet-audit/index.js';
import { MsgStore } from '../../msg/msg-store.js';
import { answerOwnInbox, pendingOwnMail } from '../../loop-agent/own-inbox.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../loop-agent/v3/kind-runners.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { voiceOnce } from '../../judge-butler/agent.js';
import type { ButlerPorts } from '../../judge-butler/body.js';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/COORD-OP-REQUEST-NO-REPLY.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { join } from 'node:path';
import { fanoutDoor, fanoutOwners, overdueAsks, ownerBodyResolverFrom, readPrescriptionMailPolicy, requestDuty, unansweredRows } from './prescription-mail.js';
import { loadOwnerBodyPolicy, type OwnerBodyFacts } from '../owner-body/index.js';

test('coordinator request scene executes its registered shard and records replies, KPI and L0 card', async () => {
  const slug = 'COORD-OP-REQUEST-NO-REPLY';
  const worldRoot = join(process.cwd(), 'src/ux-sim/worlds');
  const pack = parseYaml(readFileSync(join(worldRoot, 'packs/supervisors', `${slug}.yaml`), 'utf8'));
  const expected = JSON.parse(readFileSync(join(worldRoot, 'expect/supervisors', `${slug}.json`), 'utf8'));
  expect(pack.scenarios[0]).toEqual({ id: slug, module: `src/ux-sim/sim-world/supervisors/${slug}.ts` });
  expect(pack.fixtures.sender).toBe('OP');
  expect(pack.fixtures.recipients).toEqual(['GATE-DESK', 'GUARDIAN', 'JUDGE-BUTLER']);
  expect(expected.entries[`supervisors/${slug}`].expect).toBe('green');
  const root = join(process.cwd(), '.elanous-test');
  mkdirSync(root, { recursive: true });
  const universeRoot = mkdtempSync(join(root, 'coord-scene-'));
  const events: unknown[] = [];
  const ctx = { universeRoot, recorder: { event: (_name: string, value: unknown) => events.push(value) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([{ requests: 3, replies: 3, unanswered: 1, l0Cards: 1 }]);
});

const policy = readPrescriptionMailPolicy()!;
const now = new Date('2026-12-11T03:00:00.000Z');
const known = new Set(['OP', 'COS', 'DSP', 'GUARDIAN', 'TRAIN-MANAGER', 'GATE-DESK', 'BRD']);

test('only assign kind with the seat assignment prefix routes to the assigner', () => {
  const base = { from: 'OP', to: 'GUARDIAN', deadlineAt: '2026-12-11T02:00:00.000Z', createdAt: '2026-12-11T01:00:00.000Z' };
  const rows = unansweredRows([
    { ...base, id: 1, kind: 'assign', body: 'ordinary assignment' },
    { ...base, id: 2, kind: 'request', body: '[SEAT-ASSIGN] ordinary request' },
    { ...base, id: 3, from: 'DSP', kind: 'assign', body: '[SEAT-ASSIGN] real assignment' },
  ], policy, 'COS', now);
  expect(rows.map(r => ({ to: r.to, refs: r.refs }))).toEqual([
    { to: 'DSP', refs: ['cos:unanswered', 'cos:unanswered:assign', 'msg:3', 'owner:GUARDIAN'] },
    { to: 'OP', refs: ['cos:unanswered', 'msg:1', 'owner:GUARDIAN'] },
    { to: 'OP', refs: ['cos:unanswered', 'msg:2', 'owner:GUARDIAN'] },
  ]);
});

test('accepted receipt without a reply remains an overdue coordinator request', () => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE msg_messages (id INTEGER, sender TEXT, recipient TEXT, deadline_at TEXT, created_at TEXT, body TEXT, needs_ack INTEGER, reply_to INTEGER, kind TEXT, intent TEXT, refs_json TEXT);
      CREATE TABLE msg_receipts (message_id INTEGER, state TEXT);
      INSERT INTO msg_messages VALUES (1, 'OP', 'GUARDIAN', '2026-12-11T02:00:00.000Z', '2026-12-11T01:00:00.000Z', 'request', 0, NULL, 'request', 'request', NULL);
      INSERT INTO msg_receipts VALUES (1, 'accepted');`);
    expect(overdueAsks(db, policy, now).map(a => a.to)).toEqual(['GUARDIAN']);
    expect(overdueAsks(db, policy, now, new Set([1]))).toEqual([]);
    db.exec(`INSERT INTO msg_messages VALUES (2, 'OTHER', 'OP', NULL, '2026-12-11T02:30:00.000Z', 'not the owner', 0, 1, 'reply', 'info', NULL)`);
    expect(overdueAsks(db, policy, now).map(a => a.to)).toEqual(['GUARDIAN']);
    // COORD-INBOX-REPLY: the COS door reroutes the owner's answer to COS with forwarded-from:OP — that linked answer counts
    db.exec(`INSERT INTO msg_messages VALUES (3, 'GUARDIAN', 'COS', NULL, '2026-12-11T02:40:00.000Z', 'cannot do: busy', 0, 1, 'reply', 'info', '["forwarded-from:OP","door-tier:routine"]')`);
    expect(overdueAsks(db, policy, now)).toEqual([]);
    db.exec(`DELETE FROM msg_messages WHERE id = 3`);
    db.exec(`INSERT INTO msg_messages VALUES (4, 'GUARDIAN', 'COS', NULL, '2026-12-11T02:40:00.000Z', 'not forwarded from the asker', 0, 1, 'reply', 'info', '["forwarded-from:TC"]')`);
    expect(overdueAsks(db, policy, now).map(a => a.to)).toEqual(['GUARDIAN']);
    db.exec(`INSERT INTO msg_messages VALUES (5, 'GUARDIAN', 'OP', NULL, '2026-12-11T02:40:00.000Z', 'cannot do: busy', 0, 1, 'reply', 'info', NULL)`);
    expect(overdueAsks(db, policy, now)).toEqual([]);
  } finally { db.close(); }
});

test('a deadline prescription is selected ahead of newer ordinary questions', () => {
  const store = new MsgStore(':memory:', { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const urgent = store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', needsAck: true, deadlineAt: '2026-12-11T04:00:00.000Z', body: 'urgent' }, { dedupe: false });
    store.db.query('UPDATE msg_messages SET needs_ack = 0 WHERE id = ?').run(urgent.id);
    store.post({ from: 'OTHER', to: 'GUARDIAN', kind: 'request', intent: 'request', body: 'ordinary' }, { dedupe: false });
    expect(pendingOwnMail(store, 'GUARDIAN', now.getTime(), 1).map(m => m.id)).toEqual([urgent.id]);
  } finally { store.close(); }
});

test('each deadline request from the same sender receives its own linked reply', async () => {
  const store = new MsgStore(':memory:', { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const ids = [1, 2, 3].map(n => store.post({ from: 'OP', to: 'GUARDIAN', kind: 'request', intent: 'request', needsAck: true, deadlineAt: '2026-12-11T04:00:00.000Z', body: `request ${n}` }, { dedupe: false }).id);
    await answerOwnInbox({ address: 'GUARDIAN', store, l0: 'OP', now, voice: async () => ({ reply: '못 함: 바쁨', refs: [], folded: false }) });
    const replies = store.db.query('SELECT reply_to FROM msg_messages WHERE sender = ? ORDER BY reply_to').all('GUARDIAN') as { reply_to: number }[];
    expect(replies.map(r => r.reply_to)).toEqual(ids);
  } finally { store.close(); }
});

test('judge-butler answers a deadline request before a body that exhausts the tick', async () => {
  const root = join(process.cwd(), '.elanous-test');
  mkdirSync(root, { recursive: true });
  const stateRoot = mkdtempSync(join(root, 'coord-request-'));
  const store = new MsgStore(':memory:', { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const request = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', intent: 'request', needsAck: true, deadlineAt: '2026-12-11T04:00:00.000Z', body: 'request' }, { dedupe: false });
    expect(request.to).toBe('REVIEW-LOOP');
    expect(request.refs).toContain('voice:judge-butler');
    let clock = 0;
    const events: string[] = [];
    const memory = fileMemory(stateRoot);
    const ports: ButlerPorts = { memory, merged: new Set(), clockMs: () => clock, sign: () => {}, readCell: () => null, freshFacts: () => new Map(), expireHolds: () => { events.push('body'); clock = 30_000; return []; }, post: () => null, answerHand: () => null, escalateHand: () => null };
    const io: JudgeButlerTickIo = {
      liveContext: () => ({ view: { version: '', now, cells: [], prFacts: new Map(), hands: [], holds: [], blocks: [] }, ports, store, inbox: null, stateRoot, close: () => {} }) as never,
      smart: async () => null, voiceLlm: () => null, cards: () => undefined as never,
      early: () => ({ tick_wall_budget_sec: 20, tick_tail_reserve_sec: 0, tick_reply_max: 1, tick_sign_min_sec: 1, brain_timeout_sec: 5 }),
      compiled: () => null, processStartMs: () => 0, nowMs: () => clock, l0: () => 'OP',
      lock: () => ({ held: false, release: () => {} }), phaseBegin: () => null, recovery: () => null,
      beat: () => {}, liveWaitCells: async () => null, journalRollup: async () => null,
      inboxPass: async () => {
        events.push('inbox');
        const llm = { complete: async () => ({ text: JSON.stringify({ reply: '못 함: 바쁨', actions: [] }), model: 'test' }) };
        await answerOwnInbox({ address: 'REVIEW-LOOP', store, l0: 'OP', now, voice: m => voiceOnce({ view: { version: '', now, cells: [], prFacts: new Map(), hands: [], holds: [], blocks: [] }, ports, llm }, m) });
        return null;
      },
    };
    await judgeButlerTickWith(io)({ stateRoot, nowMs: now.getTime() });
    expect(events).toEqual(['inbox', 'body']);
    const replies = store.listThread(request.id).filter(m => m.replyTo === request.id && m.from === 'REVIEW-LOOP' && m.to === 'OP');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.body).toContain('못 함');
  } finally { store.close(); }
});

test('butler reads only tagged shared-mailbox requests and retries a failed voice without duplicating replies', async () => {
  const store = new MsgStore(':memory:', { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
  try {
    const request = store.post({ from: 'OP', to: 'JUDGE-BUTLER', kind: 'request', intent: 'request', body: 'butler request' }, { dedupe: false });
    const other = store.post({ from: 'OP', to: 'REVIEW-LOOP', kind: 'request', intent: 'request', body: 'review request' }, { dedupe: false });
    expect(request.to).toBe('REVIEW-LOOP');
    expect(request.refs).toContain('voice:judge-butler');
    expect(pendingOwnMail(store, 'JUDGE-BUTLER', now.getTime()).map(m => m.id)).toEqual([request.id]);
    expect(pendingOwnMail(store, 'JUDGE-BUTLER', now.getTime(), 10, { afterId: 0 }).map(m => m.id)).toEqual([request.id]);
    const failed = await answerOwnInbox({ address: 'JUDGE-BUTLER', store, l0: 'OP', now, answerAfterId: true, voice: async () => { throw new Error('offline'); } });
    expect(failed.failed).toEqual([request.id]);
    expect(pendingOwnMail(store, 'JUDGE-BUTLER', now.getTime()).map(m => m.id)).toEqual([request.id]);
    const answer = () => answerOwnInbox({ address: 'JUDGE-BUTLER', store, l0: 'OP', now, voice: async () => ({ reply: 'Busy', refs: [], folded: false }) });
    expect((await answer()).answered).toBe(1);
    expect((await answer()).answered).toBe(0);
    expect(store.listThread(request.id).filter(m => m.replyTo === request.id).map(m => m.from)).toEqual(['REVIEW-LOOP']);
    expect(store.listThread(other.id).filter(m => m.replyTo === other.id)).toEqual([]);
    expect(pendingOwnMail(store, 'JUDGE-BUTLER', now.getTime())).toEqual([]);
  } finally { store.close(); }
});

test('an overdue prescription starts an audit ladder episode even while ticks run', () => {
  const verdict = { id: 'guardian', flags: ['prescription-overdue'], breachSince: null } as unknown as FleetVerdict;
  expect(episodeOf(verdict)).toBe('prescription@guardian');
});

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

describe('COS-NOREPLY-ECHO-TO-SENDER: unansweredRows reassignment', () => {
  const obPolicy = loadOwnerBodyPolicy();
  const facts: OwnerBodyFacts = {
    act: a => (a === 'TC' ? 'observe-only' : a === 'DSP' || a === 'GUARDIAN' ? 'act' : 'not-a-loop'),
    ticking: a => a === 'DSP' || a === 'GUARDIAN',
    deputy: a => (a === 'TC' ? 'COS' : null),
    up: a => (a === 'TC' || a === 'COS' ? 'OP' : a === 'OP' ? 'CROWN' : null),
  };
  const resolver = ownerBodyResolverFrom(facts, obPolicy);
  const base = { from: 'OP', deadlineAt: '2026-12-11T02:00:00.000Z', createdAt: '2026-12-11T01:00:00.000Z', kind: 'request' };

  test('unavailable TC (observe-only) and ack-failed HAND-CC reassign to alternate owner instead of echoing to OP', () => {
    const rows = unansweredRows([
      { ...base, id: 10, to: 'TC', body: 'diagnose stall' },
      { ...base, id: 11, to: 'HAND-CC-1', body: 'fix cell', ackFailed: true },
      { ...base, id: 12, to: 'GUARDIAN', body: 'live acting recipient' },
    ], policy, 'COS', now, undefined, resolver);
    expect(rows.map(r => ({ to: r.to, key: r.key, reassigned: r.reassigned?.to }))).toEqual([
      { to: 'CLAUDE-OP-PROXY', key: 'cos:unanswered:reassign:10:CLAUDE-OP-PROXY', reassigned: 'CLAUDE-OP-PROXY' },
      { to: 'DSP', key: 'cos:unanswered:reassign:11:DSP', reassigned: 'DSP' },
      { to: 'OP', key: 'cos:unanswered:12', reassigned: undefined },
    ]);
  });

  test('empty asks returns [] and respects rowsPerTickMax', () => {
    expect(unansweredRows([], policy, 'COS', now, undefined, resolver)).toEqual([]);
  });
});
