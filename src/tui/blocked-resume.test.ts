// HAND-RAISE-SEMANTICS ② — a blocked seat resumes when its ✋ is answered on the ledger (HAND-02 11-30: RESOLVED by TC · COS,
// the seat still «⏸ Blocked»). Real ledger (MsgStore in a temp dir) · the clock moves with setSystemTime, never sleeps.
import { afterAll, afterEach, expect, setSystemTime, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../msg/msg-store.js';
import { applyHandOutcome, buildFederationLadder } from '../msg/hand-raise-ladder.js';
import { answerToBlockedSeat, blockAnswerLine, readBlockResumePolicy } from './blocked-resume.js';
import { createAgentEventBridge, type AgentEventSink } from './agent-event-bridge.js';

const root = mkdtempSync(join(tmpdir(), 'blocked-resume-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => { setSystemTime(); });
const T0 = Date.parse('2026-11-30T07:20:00.000Z');
const ONE_MINUTE_MS = 60_000;
let n = 0;
const freshStore = (): MsgStore => new MsgStore(join(root, `m${++n}.db`));
const ladder = buildFederationLadder({ spaces: [{ coordinator: 'TC', seats: ['TC', 'HAND-02'] }, { coordinator: 'OP', seats: ['OP', 'COS'] }] });
const deps = { ladder, now: () => Date.now(), raiseDecision: () => {} };

const hand = (from: string, to: string, block: string, reason: string): MessageEnvelope => ({
  from, to, kind: 'request', intent: 'decision', correlationId: block,
  body: `[✋ NEED HUMAN · ${from}] DSP #234425 결속 확인 필요`,
  refs: [`block:${block}`, `seat:${from}`, 'pane:p1', `reason:${reason}`],
});

test('✋ RESOLVED → the latched seat gets the answer once (seed 2) · open ✋ = keep waiting', () => {
  const store = freshStore();
  setSystemTime(new Date(T0));
  const latchAt = Date.now();
  const raised = store.post(hand('HAND-02', 'GUARDIAN', 'blk-1', 'DEPENDENCY_WAIT'));
  expect(answerToBlockedSeat(store, { seat: 'HAND-02', mailIds: [raised.id], sinceMs: latchAt })).toBeNull();
  setSystemTime(new Date(T0 + 6 * ONE_MINUTE_MS));
  applyHandOutcome(store, { msgId: raised.id, action: 'resolve', actor: 'GUARDIAN', text: 'DSP 결속 정상 — SelfImplement 경로로 진행' }, deps);
  const answer = answerToBlockedSeat(store, { seat: 'HAND-02', mailIds: [raised.id], sinceMs: latchAt });
  expect(answer?.handId).toBe(raised.id);
  expect(answer?.closedBy).toBe('resolved');
  expect(answer?.by).toBe('GUARDIAN');
  expect(answer?.text).toContain('SelfImplement 경로로 진행');
  expect(blockAnswerLine(answer!)).toStartWith(`[✋ #${raised.id} 답 도착 · GUARDIAN · resolved]`);
  // One answer resumes once.
  expect(answerToBlockedSeat(store, { seat: 'HAND-02', mailIds: [raised.id], sinceMs: latchAt, notBeforeId: answer!.answerId })).toBeNull();
});

test('a process that lost its block ids still finds the seat\'s own ✋ by seat (no mailIds) · an answer from before the latch is not this block\'s', () => {
  const store = freshStore();
  setSystemTime(new Date(T0));
  const raised = store.post(hand('HAND-02', 'TC', 'blk-2', 'DEPENDENCY_WAIT'));
  setSystemTime(new Date(T0 + 2 * ONE_MINUTE_MS));
  applyHandOutcome(store, { msgId: raised.id, action: 'resolve', actor: 'TC', text: '주인 TC-H-1 · PR #40990 위에서 이어 간다' }, deps);
  expect(answerToBlockedSeat(store, { seat: 'HAND-02', sinceMs: T0 })?.by).toBe('TC');
  // The seat latched again 10 minutes after that answer: the old answer is not a reply to the new block.
  expect(answerToBlockedSeat(store, { seat: 'HAND-02', sinceMs: T0 + 12 * ONE_MINUTE_MS })).toBeNull();
});

test('the counterpart replies to the ✋ (DEPENDENCY_WAIT · reply) → answer · REJECTED also answers (the reason goes in)', () => {
  const store = freshStore();
  setSystemTime(new Date(T0));
  const raised = store.post(hand('HAND-02', 'TC', 'blk-3', 'DEPENDENCY_WAIT'));
  setSystemTime(new Date(T0 + ONE_MINUTE_MS));
  const reply = store.post({ from: 'TC', to: 'HAND-02', kind: 'reply', intent: 'info', replyTo: raised.id, body: '#40990 착지됨 — 이어 가라' });
  expect(answerToBlockedSeat(store, { seat: 'HAND-02', mailIds: [raised.id], sinceMs: T0 })).toMatchObject({ closedBy: 'replied', answerId: reply.id, by: 'TC' });
  const store2 = freshStore();
  setSystemTime(new Date(T0));
  const r2 = store2.post(hand('HAND-02', 'TC', 'blk-4', 'HUMAN_DECISION'));
  applyHandOutcome(store2, { msgId: r2.id, action: 'reject', actor: 'TC', text: '범위 밖 — 칸 반납' }, deps);
  expect(answerToBlockedSeat(store2, { seat: 'HAND-02', mailIds: [r2.id], sinceMs: T0 })?.closedBy).toBe('rejected');
});

test('the resume window comes from graphs/policies/seat-marks.yaml (6 h lookback · 5 s slack)', () => {
  expect(readBlockResumePolicy()).toEqual({ lookbackMs: 6 * 60 * ONE_MINUTE_MS, slackMs: 5_000 });
});

test('the bridge exposes the latch (reason · detail · when) and resume() clears it — the tick\'s inputs', () => {
  const frames: unknown[] = [];
  const sink: AgentEventSink = { state: (s) => { frames.push(s); }, turn: () => {}, notice: () => {}, seatState: (input) => { frames.push(input); } };
  setSystemTime(new Date(T0));
  const bridge = createAgentEventBridge(sink, () => 't1');
  expect(bridge.latched()).toBeNull();
  bridge.blocked('DEPENDENCY_WAIT', 'plan-blocked');
  setSystemTime(new Date(T0 + 5 * ONE_MINUTE_MS));
  bridge.blocked('DEPENDENCY_WAIT', 'plan-blocked'); // a repeat keeps the first latch time
  expect(bridge.latched()).toEqual({ reason: 'DEPENDENCY_WAIT', detail: 'plan-blocked', at: T0 });
  bridge.resume();
  expect(bridge.latched()).toBeNull();
  expect(frames.at(-1)).toEqual({ state: 'IDLE' });
});
