/**
 * CAPSULE-DONE-WAKES-HAND (0.4.4 P0 · 12-03 08:5xZ) — a hand that ran `eln work next` in the background and ended its turn
 * «waiting…» gets a turn with the result, whatever happened to the chat child in between.
 *
 * Virtual clock, real modules: runShellCapsule (+ installShellCapsuleSink) → task-notification queue on a real file →
 * capsule-done-knock (frame and replay) → real TUI queue + notice producers → createIdleWakeDoor; the orphan watch reads the
 * same file through readPersistedTaskNotifications; the «new chat child» drains it through a fresh TaskNotificationQueue.
 *   ① live frame: background → done (ok) → one wake within the poll-free path, result drained into that turn
 *   ② live frame, failure: exit 1 → the hand still gets the turn (status failed, output kept)
 *   ③ the gcp3 08:45Z case: the chat child/TUI was replaced before the capsule finished (its frame goes nowhere) — the
 *      persisted completion is replayed by the watch within one poll and opens the turn
 *   ④ remote hand (els): the same TUI code on another host — its own data dir, same result
 *   ⑤ seat rule: an agent follow-up completion wakes a seat; a supplement never does; a person's chat keeps the old rule
 * Expected values are literals (rule 11).
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readPersistedTaskNotifications, TaskNotificationQueue } from '../agent/task-notification.js';
import type { CapsuleDoneEvent, CapsuleEvent } from '../turn-capsule/contract.js';
import { installShellCapsuleSink, runShellCapsule, shellCapsulePolicy } from '../turn-capsule/shell-capsule.js';
import { capsuleDoneWakes, knockCapsuleDone, wireCapsuleDoneKnock } from './capsule-done-knock.js';
import { createChildNoticeProducers } from './core/notice-producers.js';
import { createNextTuiQueue } from './core/queue.js';
import { createIdleWakeDoor } from './idle-wake-door.js';
import { createNoticeDedupeGate, completionKey } from './turn-events/notice-dedupe.js';
import { orphanedCompletions, persistedQueueStamp, startOrphanCompletionWatch, capsuleKindOfTaskId, parseCapsuleWakePolicy } from './orphan-completion-watch.js';

function virtualClock() {
  let now = 5_000_000;
  let timers: Array<{ at: number; fn: () => void; id: number; every?: number }> = [];
  let ids = 0;
  return {
    now: () => now,
    setTimer: (fn: () => void, ms: number) => { const id = ++ids; timers.push({ at: now + ms, fn, id }); return id; },
    setEvery: (fn: () => void, ms: number) => { const id = ++ids; timers.push({ at: now + ms, fn, id, every: ms }); return id; },
    clearTimer: (id: unknown) => { timers = timers.filter((timer) => timer.id !== id); },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((timer) => timer !== due);
        now = due.at;
        if (due.every) timers.push({ ...due, at: now + due.every });
        due.fn();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
      now = end;
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
  };
}

interface Result { readonly output: string; readonly exitCode: number }

/** `eln work next --seat HAND-X` as a fake process: runs `ms`, then prints `output` with `exitCode`. */
function workNext(clock: ReturnType<typeof virtualClock>, ms: number, output: string, exitCode: number) {
  return {
    tool: 'RunShell' as const, command: 'eln work next --seat HAND-X --json', clockFromSpawn: true, requestedBackground: true,
    start: (_signal: AbortSignal | undefined, spawned: () => void) => new Promise<Result>((resolve) => {
      spawned();
      clock.setTimer(() => resolve({ output, exitCode }), ms);
    }),
    describe: (result: Result) => ({ status: result.exitCode === 0 ? 'ok' as const : 'failed' as const, output: result.output }),
    started: (capsuleId: string): Result => ({ output: `started ${capsuleId}`, exitCode: -1 }),
  };
}

/** One hand TUI: real queue, notice producers, dedupe gate, idle door; the knock subscribed to a frame bus. */
function hand(sessionId: string, opts: { seat: boolean }) {
  const listeners: Array<(event: CapsuleEvent) => void> = [];
  const tuiQueue = createNextTuiQueue({ log: () => {} });
  const dedupe = createNoticeDedupeGate();
  const notices = createChildNoticeProducers(tuiQueue, { dedupe });
  const injected: unknown[] = [];
  let busy = true;
  const door = createIdleWakeDoor({ busy: () => busy, injectKey: (key) => { injected.push(key); }, queueWake: 'queue-wake', turnLifeLog: () => {} });
  door.register({ id: 'capsule-done' });
  const knockDeps = {
    sessionId,
    seen: (sid: string, capsuleId: string) => dedupe.seen(completionKey(sid, capsuleId)),
    enqueue: (event: CapsuleDoneEvent, wake?: boolean) => notices.capsuleDone(event, event.endedAt, wake),
    knock: () => { door.knock('capsule-done'); },
    busy: () => busy,
    seat: opts.seat,
  };
  const stop = wireCapsuleDoneKnock({ ...knockDeps, subscribe: (_id, listener) => { listeners.push(listener); return () => {}; } });
  return {
    tuiQueue, injected, knockDeps,
    frame: (event: CapsuleEvent) => { for (const l of listeners) l(event); },
    endTurn: () => { busy = false; },
    dispose: () => { stop(); },
  };
}

const policy = { pollMs: 15_000, graceMs: 10_000, maxAgeMs: 24 * 3_600_000 };

describe('CAPSULE-DONE-WAKES-HAND — live frame (the chat child that ran it is still there)', () => {
  test('① work next in background → ok → one wake, the next turn drains the result', async () => {
    const clock = virtualClock();
    const h = hand('hand-live', { seat: true });
    const sink = installShellCapsuleSink('hand-live', (event) => { h.frame(event); });
    const file = join(mkdtempSync(join(tmpdir(), 'cdwh-1-')), 'agent-task-notifications.json');
    const q = new TaskNotificationQueue(join(file, '..', 'results'), 10_000_000, file);
    const pending = runShellCapsule(workNext(clock, 45_000, '{"cell":"CAPSULE-DONE-WAKES-HAND"}', 0), {
      policy: shellCapsulePolicy(undefined, () => undefined), queue: q, log: () => {},
      now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    });
    await clock.advance(0); // requested background: detached at once
    const started = await pending;
    expect(started.output.startsWith('started shell-')).toBe(true);
    h.endTurn(); // «waiting for work next…»
    expect(h.injected).toEqual([]);
    await clock.advance(45_000);
    expect(h.injected).toEqual(['queue-wake']);
    expect(h.tuiQueue.autoDispatchCount).toBe(1);
    const drained = new TaskNotificationQueue(join(file, '..', 'results'), 10_000_000, file).drainForParentSessionOrUnscoped('hand-live');
    expect(drained.map((n) => [n.state, n.output])).toEqual([['done', '{"cell":"CAPSULE-DONE-WAKES-HAND"}']]);
    sink.dispose(); h.dispose();
  });

  test('② failure path: work next exits 1 → the hand still gets its turn with the error', async () => {
    const clock = virtualClock();
    const h = hand('hand-fail', { seat: true });
    const sink = installShellCapsuleSink('hand-fail', (event) => { h.frame(event); });
    const file = join(mkdtempSync(join(tmpdir(), 'cdwh-2-')), 'agent-task-notifications.json');
    const q = new TaskNotificationQueue(join(file, '..', 'results'), 10_000_000, file);
    const pending = runShellCapsule(workNext(clock, 20_000, 'board unreachable', 1), {
      policy: shellCapsulePolicy(undefined, () => undefined), queue: q, log: () => {},
      now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    });
    await clock.advance(0);
    await pending;
    h.endTurn();
    await clock.advance(20_000);
    expect(h.injected).toEqual(['queue-wake']);
    const [note] = readPersistedTaskNotifications(file);
    expect([note?.state, note?.output, note?.errorMessage]).toEqual(['error', 'board unreachable', 'capsule failed']);
    sink.dispose(); h.dispose();
  });
});

describe('CAPSULE-DONE-WAKES-HAND — the frame is lost (child replaced · TUI re-exec)', () => {
  async function orphanRun(sessionId: string, root: string, status: 0 | 1) {
    const clock = virtualClock();
    const file = join(root, 'agent-task-notifications.json');
    const q = new TaskNotificationQueue(join(root, 'results'), 10_000_000, file);
    // The OLD chat child runs the capsule; its frames go to a reader that is gone after the re-exec.
    const lost: CapsuleEvent[] = [];
    const oldSink = installShellCapsuleSink(sessionId, (event) => { lost.push(event); });
    const pending = runShellCapsule(workNext(clock, 25_000, status === 0 ? 'claimed CELL-9' : 'claim refused', status), {
      policy: shellCapsulePolicy(undefined, () => undefined), queue: q, log: () => {},
      now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    });
    await clock.advance(0);
    await pending;
    // The NEW TUI image boots (same session) — idle, nothing knocked yet.
    const h = hand(sessionId, { seat: true });
    h.endTurn();
    const watch = startOrphanCompletionWatch({
      sessionId, policy, read: () => readPersistedTaskNotifications(file), stamp: () => persistedQueueStamp(file),
      deliver: (event) => { knockCapsuleDone(h.knockDeps, event, 'replay'); },
      now: clock.now, setInterval: clock.setEvery, clearInterval: clock.clearTimer, log: () => {},
    });
    await clock.advance(25_000); // the old child finishes — into the closed pipe
    expect(lost.map((e) => e.type)).toEqual(['capsule-progress', 'capsule-done']);
    const injectedAtDone = [...h.injected];
    await clock.advance(30_000); // grace (10 s) + one poll (15 s) has passed
    watch.stop(); oldSink.dispose(); h.dispose();
    const drained = new TaskNotificationQueue(join(root, 'results'), 10_000_000, file).drainForParentSessionOrUnscoped(sessionId);
    return { injectedAtDone, injected: h.injected, actionable: h.tuiQueue.autoDispatchCount, drained };
  }

  test('③ gcp3 08:45Z: the persisted completion is replayed and opens the turn (ok and failed)', async () => {
    const ok = await orphanRun('hand-orphan-ok', mkdtempSync(join(tmpdir(), 'cdwh-3a-')), 0);
    expect(ok.injectedAtDone).toEqual([]);
    expect(ok.injected).toEqual(['queue-wake']);
    expect(ok.actionable).toBe(1);
    expect(ok.drained.map((n) => [n.state, n.output])).toEqual([['done', 'claimed CELL-9']]);
    const failed = await orphanRun('hand-orphan-fail', mkdtempSync(join(tmpdir(), 'cdwh-3b-')), 1);
    expect(failed.injected).toEqual(['queue-wake']);
    expect(failed.drained.map((n) => [n.state, n.output])).toEqual([['error', 'claim refused']]);
  });

  test('④ remote hand (els · its own host and data dir): same code, same wake', async () => {
    const remote = await orphanRun('hand-remote-gcp3', mkdtempSync(join(tmpdir(), 'cdwh-remote-gcp3-')), 0);
    expect(remote.injected).toEqual(['queue-wake']);
    expect(remote.drained.map((n) => n.output)).toEqual(['claimed CELL-9']);
  });

  test('a live frame and a later replay of the same capsule surface once (shared dedupe gate)', () => {
    const h = hand('hand-dup', { seat: true });
    h.endTurn();
    const event: CapsuleDoneEvent = { type: 'capsule-done', capsuleId: 'shell-abc-1', kind: 'shell', sessionId: 'hand-dup',
      startedAt: 1, endedAt: 2, status: 'ok', summary: 'RunShell eln work next · ok · 1s' };
    h.frame(event);
    knockCapsuleDone(h.knockDeps, event, 'replay');
    expect(h.injected).toEqual(['queue-wake']);
    expect(h.tuiQueue.count).toBe(1);
  });
});

describe('CAPSULE-DONE-WAKES-HAND — who wakes', () => {
  const done = (capsuleId: string, kind: CapsuleDoneEvent['kind'], delivery?: 'supplement'): CapsuleDoneEvent => ({
    type: 'capsule-done', capsuleId, kind, sessionId: 'w-1', startedAt: 1, endedAt: 2, status: 'ok', summary: 'x · ok · 1s',
    ...(delivery ? { delivery } : {}),
  });

  test('⑤ the wake table', () => {
    expect([
      capsuleDoneWakes(done('shell-k1-1', 'shell'), false),
      capsuleDoneWakes(done('shell:sh-1:1', 'shell'), false),
      capsuleDoneWakes(done('agent-1', 'agent'), false),
      capsuleDoneWakes(done('agent-1', 'agent'), true),
      capsuleDoneWakes(done('agent-2', 'agent', 'supplement'), true),
      capsuleDoneWakes(done('self-implement-stop:r:t', 'harness'), true),
    ]).toEqual([true, true, false, true, false, true]);
  });

  test('⑤ a seat hand with a background Agent follow-up gets a turn; a supplement stays a passive row', () => {
    const h = hand('w-1', { seat: true });
    h.endTurn();
    h.frame(done('agent-sup', 'agent', 'supplement'));
    expect(h.injected).toEqual([]);
    h.frame(done('agent-follow', 'agent'));
    expect(h.injected).toEqual(['queue-wake']);
  });
});

describe('orphanedCompletions · the watch', () => {
  const row = (over: Record<string, unknown>) => ({ taskId: 'shell-x-1', parentSessionId: 's', agentName: 'RunShell', state: 'done',
    output: 'o', truncated: false, durationMs: 1_000, finishedAt: 100_000, ...over }) as never;

  test('own session · terminal · not supplement · past grace · inside max age', () => {
    const events = orphanedCompletions([
      row({}),
      row({ taskId: 'other', parentSessionId: 'other-session' }),
      row({ taskId: 'unscoped', parentSessionId: undefined }),
      row({ taskId: 'young', finishedAt: 195_000 }),
      row({ taskId: 'ancient', finishedAt: 100_000 - 25 * 3_600_000 }),
      row({ taskId: 'sup', completionDelivery: 'supplement' }),
      row({ taskId: 'shell-watch:h:1', state: 'running' }),
      row({ taskId: 'agent-7', state: 'error' }),
    ], 's', 200_000, policy);
    expect(events.map((e) => [e.capsuleId, e.kind, e.status])).toEqual([['shell-x-1', 'shell', 'ok'], ['agent-7', 'agent', 'failed']]);
  });

  test('kind by id shape', () => {
    expect(['shell-a-1', 'shell:h:2', 'self-implement-stop:r:t', 'graph:g/r', 'f00d-uuid'].map(capsuleKindOfTaskId))
      .toEqual(['shell', 'shell', 'harness', 'graph', 'agent']);
  });

  test('an unchanged file is not re-read; each completion is handed over once', () => {
    let reads = 0;
    let stamp = 1;
    const handed: string[] = [];
    const watch = startOrphanCompletionWatch({
      sessionId: 's', policy, read: () => { reads++; return [row({})]; }, stamp: () => stamp,
      deliver: (event) => { handed.push(event.capsuleId); }, now: () => 200_000,
      setInterval: () => 0, clearInterval: () => {}, log: () => {},
    });
    expect(watch.check()).toBe(0);
    stamp = 2;
    expect(watch.check()).toBe(0);
    expect([reads, handed]).toEqual([2, ['shell-x-1']]);
    watch.stop();
  });

  test('policy YAML: seconds/minutes/hours → ms; unreadable values fall back', () => {
    expect(parseCapsuleWakePolicy('orphan_watch: { poll_sec: 5, grace_sec: 2, max_age_h: 1 }\ndead_wait: { after_min: 4, marker: "M" }\n'))
      .toEqual({ pollMs: 5_000, graceMs: 2_000, maxAgeMs: 3_600_000, deadWaitMs: 240_000, deadWaitMarker: 'M' });
    expect(parseCapsuleWakePolicy('orphan_watch: { poll_sec: -1 }\n').pollMs).toBe(15_000);
  });
});
