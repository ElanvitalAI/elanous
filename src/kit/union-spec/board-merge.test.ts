import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';

test('board retains member names while measuring queue and work', async () => {
  const spec = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'board-merge' }, spec: {
    goal: 'synthetic', bodies: { a: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'blackboard', tasks: ['part'], workers: [{ name: 'Ada', body: 'a' }], claimFor: '1s' },
    // 출처: 내부 문서 `UNION-SPEC` — one member and a bounded run isolate the name and timing paths.
    budgets: { wall: '2s', members: 1, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 },
  } }));
  if (Array.isArray(spec)) throw new Error(JSON.stringify(spec));
  let now = 0;
  const result = await runPattern(spec, { now: () => now, record() {}, async launch(_request, _signal, lifecycle) {
    lifecycle?.waiting(); now += 300; lifecycle?.started(); now += 200;
    return { ok: true, output: '{"answer":"finished"}' };
  } });
  expect(result.endReason).toBe('done');
  expect(result.board?.results).toEqual({ part: 'finished' });
  expect(result.board?.timings).toEqual({ part: { waitedSeconds: 0.3, workedSeconds: 0.2 } });
  expect(result.attempts[0]?.name).toBe('Ada');
});
