import { CAPSULE_FRAME_PREFIX, encodeCapsuleFrame, parseCapsuleFrame } from '../../../turn-capsule/capsule-frame.js';
import type { CapsuleDoneEvent, CapsuleEvent } from '../../../turn-capsule/contract.js';
import { knockCapsuleDone, wireCapsuleDoneKnock, type CapsuleDoneKnockDeps } from '../../../tui/capsule-done-knock.js';
import { CapsuleActivity } from '../../../tui/chat/capsule-activity.js';
import { createChildNoticeProducers } from '../../../tui/core/notice-producers.js';
import { createNextTuiQueue } from '../../../tui/core/queue.js';
import { completionKey, createNoticeDedupeGate } from '../../../tui/turn-events/notice-dedupe.js';
import type { SimWorldScenario } from '../types.js';

const cell = 'SHELL-WORKER-SESSION-3';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: cell,
  title: 'The original seat shows the running shell and receives one completion across live delivery and replay',
  async run(ctx) {
    const sessionId = `seat-${ctx.seed}`;
    const originalTab = new CapsuleActivity(sessionId);
    const queue = createNextTuiQueue();
    const dedupe = createNoticeDedupeGate();
    const notices = createChildNoticeProducers(queue, { dedupe });
    let listener: ((event: CapsuleEvent) => void) | undefined;
    let wakes = 0;
    const deps: CapsuleDoneKnockDeps = {
      sessionId,
      seat: true,
      subscribe: (_session, receive) => {
        listener = receive;
        return () => { listener = undefined; };
      },
      seen: (session, id) => dedupe.seen(completionKey(session, id)),
      enqueue: (event, wake) => notices.capsuleDone(event, event.endedAt, wake),
      knock: () => { wakes++; },
    };
    const stop = wireCapsuleDoneKnock(deps);
    const receive = (event: CapsuleEvent) => {
      const frame = encodeCapsuleFrame(event);
      const parsed = parseCapsuleFrame(frame.slice(CAPSULE_FRAME_PREFIX.length), sessionId);
      if (!parsed) return null;
      listener?.(parsed);
      return originalTab.accept(parsed);
    };

    try {
      const done: CapsuleDoneEvent = {
        type: 'capsule-done', kind: 'shell', capsuleId: `shell-build-${ctx.seed}`, sessionId,
        startedAt: 1_000, endedAt: 16_000, status: 'ok', summary: 'RunShell build · ok · 15s',
      };
      receive({
        type: 'capsule-progress', kind: done.kind, capsuleId: done.capsuleId, sessionId,
        at: 11_000, line: 'RunShell build · detached after 10s',
      });
      const running = originalTab.runningLines();
      const noticesWhileRunning = queue.items.length;
      receive({ ...done, sessionId: `${sessionId}-other` });
      const foreignNotices = queue.items.length;
      const completion = receive(done);
      const delivered = queue.items.filter(item => item.kind === 'notice' && item.source === 'capsule-done');
      queue.removeCapsuleDoneNotice(done.capsuleId);
      knockCapsuleDone(deps, done, 'replay');
      const duplicate = receive(done);
      const data = {
        running, noticesWhileRunning, foreignNotices, elapsedMs: done.endedAt - done.startedAt,
        delivered: delivered.length, wakes, replayedNotices: queue.items.length,
        finished: completion?.status, duplicateTranscript: duplicate !== null,
        runningAfterCompletion: originalTab.runningLines(),
      };
      ctx.recorder.event(cell, data);
      if (data.running.length !== 1 || !data.running[0]?.includes('1 running') || data.noticesWhileRunning !== 0
        || data.foreignNotices !== 0 || data.elapsedMs <= 10_000 || data.delivered !== 1 || data.wakes !== 1
        || data.replayedNotices !== 0 || data.finished !== 'ok' || data.duplicateTranscript || data.runningAfterCompletion.length !== 0) {
        return { ok: false, reason: 'Original seat shell notification mismatch', diff: JSON.stringify(data) };
      }
      return { ok: true };
    } finally {
      stop();
    }
  },
}];
