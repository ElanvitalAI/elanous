// TURN-FIELD-BUG-2 (OP #90245 · OP #90723 · OP #260080):
// Isolated 3-restart verification across all candidate reinjection paths without restarting any live seat:
//   1. Resumed TUI session transcript (`src/session/chat.ts:takeResumeBoundary`) — 3 restarts → resume boundary emitted
//      each boot with `turn-life:resume-boundary` (`source: 'session-resume'`), zero re-execution of the completed request.
//   2. `schedule-wakeup` ledger restore (`src/skills/tools/schedule-wakeup.ts:restoreFromPersist`) — already-fired one-shot
//      (`fireCount >= 1`) & stale overdue one-shot are dropped across 3 restarts (`turn-life:wakeup-restore`, `source: 'schedule-wakeup'`), 0 re-injections.
//   3. `seat plan` active item restore (`src/tui/seat-mail-plan.ts:wireSeatMailToPlan`) — completed (`done`) and acked
//      (`mailId <= cursor`) items are excluded across 3 restarts (`turn-life:plan-boot-sweep`, `source: 'seat-plan'`), 0 re-injections.
//   4. `seat-inplace-wire` / migrate carry restore (`src/tui/seat-inplace-wire.ts:restoreSeatCarry` & `src/seat/inplace-update.ts:takeCarry`) —
//      carry consumed atomically once (`rmSync`), restarts 2 & 3 observe `restored: false` (`turn-life:carry-restore`, `source: 'seat-inplace-carry'`), 0 re-injections.
//   5. `src/tui/entry.ts` `turn-life:turn-start` (all 5 emission points) & `turn-life:turn-end` ALWAYS carry an explicit `source` field.
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import type { LLMMessage, LLMProvider } from '../llm.js';
import { IN_PLACE_SEATS, writeCarry } from '../seat/inplace-update.js';
import type { SeatPlanItem, SeatPlanSaved, SeatPlanStore } from './seat-mail-plan.js';
import { wireSeatMailToPlan } from './seat-mail-plan.js';
import { restoreSeatCarry, type SeatInPlacePorts } from './seat-inplace-wire.js';
import { appendMessage, createSession } from '../session/index.js';
import { RESUME_BOUNDARY_BLOCK, resetResumeBoundaryForTest, runTurn } from '../session/chat.js';
import { createWakeupScheduler, type WakeupEntry, type WakeupPersistence } from '../skills/tools/schedule-wakeup.js';
import * as actualUserIntent from '../user-intent/index.js';

const COMPLETED_ORDER_TEXT = '상태줄에 버전 261117_2055·dev 가 보이는지 한 줄 OP 에.';
// 출처: TURN-FIELD-BUG-2 doneCriterion — 재기동·깨움 3회 독립 회차 검증.
const RESTART_ROUNDS = [1, 2, 3] as const;

let root = '';
const savedEnv: Record<string, string | undefined> = {};
const intentSpy = spyOn(actualUserIntent, 'userIntentLogger').mockImplementation(() => ({ emit: () => null } as never));

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'turn-field-bug-2-'));
  for (const key of ['HOME', 'ELANOUS_SESSION_ROOT']) savedEnv[key] = process.env[key];
  process.env.HOME = root;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
});

afterAll(() => {
  intentSpy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

function recordingProvider() {
  const requests: LLMMessage[][] = [];
  const provider: LLMProvider = {
    name: 'synth-field2',
    defaultModel: 'synth-model',
    available: () => true,
    async *chat() { yield 'ok'; },
    async *streamChat(messages) {
      requests.push(structuredClone(messages));
      yield { type: 'text', delta: 'ok' };
    },
  };
  return { requests, provider };
}

function captureTurnLife() {
  const events: Array<{ event: string; data: Record<string, unknown> }> = [];
  const spy = spyOn(debug, 'log').mockImplementation((category: string, event: string, data?: Record<string, unknown>) => {
    if (category === 'turn-life') events.push({ event, data: { ...(data ?? {}) } });
  });
  return { events, restore: () => spy.mockRestore() };
}

describe('TURN-FIELD-BUG-2 — 3-restart isolation across all reinjection candidates & turn-life source', () => {
  test('resumed TUI session applies resume-boundary and emits turn-life:resume-boundary (source=session-resume) on all 3 restarts', async () => {
    const session = createSession({ source: 'tui', provider: 'synth-field2', model: 'synth-model' });
    appendMessage(session.id, { role: 'user', content: COMPLETED_ORDER_TEXT, ts: '2026-11-17T12:00:00.000Z' });
    appendMessage(session.id, { role: 'user', content: '[사용자가 이 턴을 중단했습니다]', ts: '2026-11-17T12:00:05.000Z' });

    const { requests, provider } = recordingProvider();
    const captured = captureTurnLife();
    try {
      for (const round of RESTART_ROUNDS) {
        resetResumeBoundaryForTest(session.id);
        await runTurn({
          userConfig: { chat: {}, llm: { provider: provider.name, model: provider.defaultModel, memoryJudge: { enabled: false, crossRecall: false } } } as never,
          sessionId: session.id,
          userText: `[notice · seat-mail] restart-wake round ${round}`,
          systemPrompt: 'synthetic seat system prompt',
          skipMemoryInjection: true,
          provider,
        });
      }
    } finally {
      captured.restore();
    }

    expect(requests).toHaveLength(RESTART_ROUNDS.length);
    for (let i = 0; i < RESTART_ROUNDS.length; i += 1) {
      const rendered = requests[i]!.map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
      expect(rendered).toContain(RESUME_BOUNDARY_BLOCK);
      // Verify the new turn prompt itself is the wake notice, never a re-injected copy of the completed order.
      const lastUser = [...requests[i]!].reverse().find(m => m.role === 'user');
      expect(String(lastUser?.content ?? '')).not.toContain(COMPLETED_ORDER_TEXT);
    }

    const boundaryEvents = captured.events.filter(e => e.event === 'turn-life:resume-boundary');
    expect(boundaryEvents).toHaveLength(RESTART_ROUNDS.length);
    for (const ev of boundaryEvents) {
      expect(ev.data).toMatchObject({
        source: 'session-resume',
        origin: 'src/session/chat.ts:takeResumeBoundary',
        sessionId: session.id,
        eventId: session.id,
      });
    }
  });

  test('candidate 1 (schedule-wakeup restore): already-fired and stale one-shots produce 0 reinjections across 3 restarts', () => {
    const baseMs = Date.parse('2026-12-01T08:00:00.000Z');
    // 출처: TURN-FIELD-BUG-2 — 최근 발화 완료(fireCount=1) 1건 + 3시간 경과 낡은 일회성 1건.
    const recentDueMs = Date.parse('2026-12-01T07:55:00.000Z');
    const staleDueMs = Date.parse('2026-12-01T04:00:00.000Z');
    let persisted: WakeupEntry[] = [
      { id: 'w1', reason: COMPLETED_ORDER_TEXT, dueAt: recentDueMs, retried: false, fireCount: 1 },
      { id: 'w2', reason: `${COMPLETED_ORDER_TEXT} (stale)`, dueAt: staleDueMs, retried: false, fireCount: 0 },
    ];
    const store: WakeupPersistence = {
      load: () => persisted.map(entry => ({ ...entry })),
      save: (entries) => { persisted = entries.map(entry => ({ ...entry })); },
    };

    const reinjected: string[] = [];
    const turnLifeEvents: Array<{ event: string; data: Record<string, unknown> }> = [];
    for (const round of RESTART_ROUNDS) {
      const scheduledFns: Array<() => void> = [];
      const scheduler = createWakeupScheduler({
        startTurnIfIdle: (input) => {
          reinjected.push(input);
          return { opened: true, turnId: `turn-${round}` };
        },
        now: () => baseMs + round * 1000,
        setTimer: (fn) => { scheduledFns.push(fn); return { unref() {} } as never; },
        clearTimer: () => {},
        persist: store,
        sessionId: 'sess-field2-wakeup',
        turnLifeLog: (event, data) => { turnLifeEvents.push({ event, data }); },
      });
      for (const fn of scheduledFns) fn();
      expect(scheduler.list()).toEqual([]);
      scheduler.dispose();
    }

    expect(reinjected).toEqual([]);
    expect(persisted).toEqual([]);
    expect(turnLifeEvents).toContainEqual(expect.objectContaining({
      event: 'turn-life:wakeup-restore',
      data: expect.objectContaining({
        source: 'schedule-wakeup',
        origin: 'src/skills/tools/schedule-wakeup.ts:restoreFromPersist',
        droppedFired: 1,
        droppedStale: 1,
        restored: 0,
      }),
    }));
  });

  test('candidate 2 (seat plan restore): completed and already-acked plan items produce 0 reinjections across 3 restarts', () => {
    const baseMs = Date.parse('2026-12-01T08:00:00.000Z');
    const savedItems: SeatPlanItem[] = [
      {
        id: 'task-done-1',
        sourceRequestId: 'mail#100',
        sourceText: COMPLETED_ORDER_TEXT,
        title: COMPLETED_ORDER_TEXT,
        deps: [],
        status: 'done',
        priority: 'normal',
        seq: 1,
        receivedAt: baseMs - 60_000,
        doneEvidence: 'completed before restart',
      },
      {
        id: 'task-acked-2',
        sourceRequestId: 'mail#101',
        sourceText: COMPLETED_ORDER_TEXT,
        title: COMPLETED_ORDER_TEXT,
        deps: [],
        status: 'active',
        priority: 'normal',
        seq: 2,
        receivedAt: baseMs - 60_000,
      },
    ];
    let state: SeatPlanSaved = { items: savedItems, absorbedUpTo: 101 };
    const store: SeatPlanStore = {
      load: () => structuredClone(state),
      save: (next) => { state = structuredClone(next); },
    };

    const enqueued: SeatPlanItem[] = [];
    const captured = captureTurnLife();
    try {
      for (const round of RESTART_ROUNDS) {
        wireSeatMailToPlan(
          { enqueue: (task) => { enqueued.push(task); }, snapshot: () => enqueued },
          {
            seat: 'SYNTH-SEAT',
            ledger: {
              list: () => [],
              getCursor: () => 101,
            },
            store,
            now: () => baseMs + round * 1000,
          },
        );
      }
    } finally {
      captured.restore();
    }

    expect(enqueued).toEqual([]);
    const sweeps = captured.events.filter(e => e.event === 'turn-life:plan-boot-sweep');
    expect(sweeps).toHaveLength(RESTART_ROUNDS.length);
    expect(sweeps[0]!.data).toMatchObject({
      source: 'seat-plan',
      origin: 'src/tui/seat-mail-plan.ts:wireSeatMailToPlan',
      seat: 'SYNTH-SEAT',
      expiredCount: 1,
      expiredIds: ['task-acked-2'],
      remainingActive: 0,
    });
    // Subsequent restarts see 0 remaining active and 0 reinjections.
    expect(sweeps[1]!.data).toMatchObject({ source: 'seat-plan', expiredCount: 0, remainingActive: 0 });
    expect(sweeps[2]!.data).toMatchObject({ source: 'seat-plan', expiredCount: 0, remainingActive: 0 });
  });

  test('candidate 3 (seat-inplace-wire / migrate carry): carry file is consumed once; restarts 2 and 3 reinject 0 items', () => {
    const carryRoot = mkdtempSync(join(tmpdir(), 'turn-field-bug-2-carry-'));
    const seat = IN_PLACE_SEATS[0]!;
    const nowMs = Date.parse('2026-12-01T08:00:00.000Z');
    const sessionId = 'sess-field2-carry';

    writeCarry(carryRoot, {
      v: 1,
      seat,
      sessionId,
      fromCommit: 'aaaaaaa',
      toCommit: 'bbbbbbb',
      writtenAt: nowMs,
      draft: '',
      queuedPersonLines: ['fresh queued line'],
      notices: [],
      durable: {},
      durableFiles: {},
    });

    const restoredPerRound: boolean[] = [];
    const enqueuedLines: string[] = [];
    const enqueuedNotices: string[] = [];
    const captured = captureTurnLife();
    try {
      for (const round of RESTART_ROUNDS) {
        const ports: SeatInPlacePorts = {
          seat,
          sessionId: () => sessionId,
          carryRoot,
          installRoot: carryRoot,
          runningCommit: 'bbbbbbb',
          installedCommit: () => 'bbbbbbb',
          busy: () => false,
          capsulesActive: () => false,
          draft: () => '',
          setDraft: () => {},
          lastHumanKeyAt: () => 0,
          queueItems: () => [],
          enqueuePerson: (line) => { enqueuedLines.push(line); },
          enqueueNotice: (text) => { enqueuedNotices.push(text); },
          provider: () => undefined,
          durableFiles: () => ({}),
          releaseWindow: () => null,
          probe: () => true,
          leave: () => {},
          card: () => {},
          now: () => nowMs + round * 1000,
        };
        restoredPerRound.push(restoreSeatCarry(ports).restored);
      }
    } finally {
      captured.restore();
      rmSync(carryRoot, { recursive: true, force: true });
    }

    expect(restoredPerRound).toEqual([true, false, false]);
    expect(enqueuedLines).toEqual(['fresh queued line']);
    expect(enqueuedNotices).toEqual([]);
    expect(captured.events).toContainEqual(expect.objectContaining({
      event: 'turn-life:carry-restore',
      data: expect.objectContaining({
        source: 'seat-inplace-carry',
        origin: 'src/tui/seat-inplace-wire.ts:restoreSeatCarry',
        seat,
        eventId: sessionId,
        restored: true,
      }),
    }));
  });

  test('src/tui/entry.ts emits an explicit source field on all 5 turn-life:turn-start points and turn-life:turn-end', () => {
    const entry = readFileSync(new URL('./entry.ts', import.meta.url), 'utf8');

    // Main chat turn-start block
    const startAt = entry.indexOf("emitTurnLife('turn-life:turn-start', {");
    const startBlock = entry.slice(startAt, entry.indexOf('turnSessionId,', startAt) + 20);
    expect(startBlock).toContain('source: resolvedSource,');

    // Non-chat busy turn-starts: compact can be manual or triggered by input lag.
    const busyStarts = entry.match(/emitTurnLife\('turn-life:turn-start', \{ door: '[a-z]+', turnSessionId: [^}]*\}\)/g) ?? [];
    expect(busyStarts).toHaveLength(4);
    expect(busyStarts).toContain("emitTurnLife('turn-life:turn-start', { door: 'internal', turnSessionId: compactSessionId, eventId: compactSessionId, source: trigger === undefined ? 'slash:compact' : 'input-lag:compact' })");
    expect(busyStarts).toContain("emitTurnLife('turn-life:turn-start', { door: 'provider', turnSessionId: id, eventId: id, source: 'slash:model' })");
    expect(busyStarts).toContain("emitTurnLife('turn-life:turn-start', { door: 'harness', turnSessionId: id, eventId: id, source: 'slash:harness' })");
    expect(busyStarts).toContain("emitTurnLife('turn-life:turn-start', { door: 'internal', turnSessionId: id, eventId: id, source: 'slash:now' })");

    // Chat turn-end block
    const endAt = entry.indexOf("emitTurnLife('turn-life:turn-end', {");
    const endBlock = entry.slice(endAt, entry.indexOf('queued: queue.count,', endAt) + 30);
    expect(endBlock).toContain("source: vanishTurnSource ?? vanishTurnDoor ?? 'human',");
  });
});
