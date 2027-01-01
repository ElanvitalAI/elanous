// A board enters through the Union document; only the member and its single outside place are synthetic.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import type { PatternPorts } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario } from '../types.js';

const document = (tasks: string[], wall: string) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'board-clocks' }, spec: {
  goal: 'synthetic', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } }, c: { needs: { verbs: ['research'] } } },
  topology: { pattern: 'blackboard', tasks, workers: [{ name: 'a', body: 'a' }, { name: 'b', body: 'b' }, { name: 'c', body: 'c' }], claimFor: '180ms' },
  budgets: { wall, members: 3, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 1, ladderUp: 0 },
} });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIX-WAYS-BOARD-TIME-STARTS-WITH-THE-WORK', title: 'A board task is not lost while its worker still waits for a place',
  async run(ctx) {
    const queue: (() => void)[] = [];
    const events: { id: string; verb: string; waited: number }[] = [];
    let held = false, maxHeld = 0, holders = 0;
    const running = new Set<string>();
    const overlaps: string[] = [];
    const launch: PatternPorts['launch'] = async ({ task, needs }, signal, lifecycle) => {
      const enqueued = Date.now(); lifecycle?.waiting();
      return await new Promise(resolve => {
        let finished = false, acquired = false;
        const release = () => {
          if (finished) return; finished = true;
          const at = queue.indexOf(start); if (at >= 0) queue.splice(at, 1);
          signal?.removeEventListener('abort', abort);
          if (acquired) { holders--; running.delete(task.taskId.split('-').slice(0, 2).join('-')); held = false; queue.shift()?.(); }
        };
        const abort = () => { release(); resolve({ ok: false, output: '' }); };
        const start = () => {
          if (signal?.aborted) return abort();
          held = true; acquired = true; holders++; maxHeld = Math.max(maxHeld, holders);
          const key = task.taskId.split('-').slice(0, 2).join('-');
          if (running.has(key)) overlaps.push(key); running.add(key);
          events.push({ id: task.taskId, verb: needs.verbs[0]!, waited: Date.now() - enqueued });
          lifecycle?.started();
          if (task.taskId === 'board-1-1') return; // this body goes silent until cancelled
          setTimeout(() => { if (finished) return; release(); resolve({ ok: true, output: JSON.stringify({ answer: task.taskId }) }); }, 10); // outside body answers after starting
        };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort(); else if (held) queue.push(start); else start();
      });
    };
    const began = Date.now();
    const result = await runUnionDocument(document(['silent', 'waited', 'third', 'fourth'], '2s'), { now: Date.now, record() {}, launch });
    const board = result.record.board;
    assert.equal(board?.results.waited, 'board-2-1', `C1 expected board-2-1, observed ${JSON.stringify(board)}`);
    const waited = events.find(e => e.id === 'board-2-1');
    assert.ok(waited && waited.waited >= 180, `C1 expected wait >=180ms, observed ${JSON.stringify(waited)}`);
    const timing = board?.timings?.waited;
    assert.ok(timing && timing.waitedSeconds !== null && timing.waitedSeconds >= 0.18, `C1 expected waitedSeconds >=0.18, observed ${JSON.stringify(timing)}`);
    assert.ok(timing && timing.workedSeconds !== null && timing.workedSeconds > 0 && timing.workedSeconds < 0.18, `C1 expected 0 < workedSeconds < 0.18, observed ${JSON.stringify(timing)}`);
    assert.equal(board?.results.silent, 'board-1-2', `C2 expected board-1-2, observed ${JSON.stringify(board)}`);
    assert.notEqual(events.find(e => e.id === 'board-1-1')?.verb, events.find(e => e.id === 'board-1-2')?.verb, `C2 expected another member, observed ${JSON.stringify(events)}`);
    assert.equal(board?.reason, 'done', `U1 expected done, observed ${JSON.stringify(board)}`);
    assert.equal(Object.keys(board?.results ?? {}).length, 4, `U1 expected four results, observed ${JSON.stringify(board)}`);
    assert.deepEqual(overlaps, [], `expected no overlapping ownership, observed ${JSON.stringify(overlaps)}`);
    assert.equal(maxHeld, 1, `expected one place, observed ${maxHeld}`);
    assert.ok(Date.now() - began < 2000, `expected run under 2000ms, observed ${Date.now() - began}ms`);
    const noPlace = await runUnionDocument(document(['no place'], '250ms'), { now: Date.now, record() {}, async launch(_request, signal, lifecycle) {
      lifecycle?.waiting();
      return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }));
    } });
    assert.equal(noPlace.record.board?.stuck?.['no place'], 'no place before the run deadline', `E1 expected no place before the run deadline, observed ${JSON.stringify(noPlace.record.board)}`);
    const wallDocument = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'wall-evidence' }, spec: {
      goal: 'synthetic', bodies: { a: { needs: { verbs: ['make'] } } },
      topology: { pattern: 'blackboard', tasks: ['a'], workers: [{ name: 'w', body: 'a' }], claimFor: '2s' },
      budgets: { wall: '100ms', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
    } });
    const wall = await runUnionDocument(wallDocument, { now: Date.now, record() {}, async launch(_request, signal) {
      return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }));
    } });
    assert.equal(wall.record.board?.reason, 'failed', `expected failed, observed ${wall.record.board?.reason}`);
    assert.equal(wall.record.board?.stuck?.a, 'wall-time budget exhausted', `expected wall-time budget exhausted, observed ${wall.record.board?.stuck?.a}`);
    ctx.recorder.event('board-clocks', { events, board, noPlace: noPlace.record.board });
    return { ok: true };
  },
}];
