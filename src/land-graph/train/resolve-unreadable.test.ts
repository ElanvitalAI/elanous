import { expect, test } from 'bun:test';
import { childResolve, type sh } from './live.js';

test('incomplete, duplicate, foreign and unreadable child answers leave every PR queued', async () => {
  for (const out of [
    '{"cars":[{"pr":1}],"skipped":[]}',
    '{"cars":[{"pr":1},{"pr":1}],"skipped":[]}',
    '{"cars":[{"pr":1},{"pr":3}],"skipped":[]}',
    '{"cars":[],"skipped":[{"pr":1},{"pr":2}]}',
    '{"cars":', '', 'unknown',
  ]) {
    const run = (async () => ({ rc: 0, out })) as unknown as typeof sh;
    const result = await childResolve({ timeoutMs: 100, run })([1, 2]); // 출처: #45405 synthetic reader boundary
    expect(result.cars).toEqual([]);
    expect(result.skipped.map(s => [s.pr, s.transient])).toEqual([[1, true], [2, true]]);
  }
});

test('simultaneous questions share one fresh read and later questions read again', async () => {
  let calls = 0;
  const run = (async (_cmd: string, args: string[]) => {
    calls++;
    const prs = args.slice(5).map(Number);
    return { rc: 0, out: JSON.stringify({ cars: calls === 1 ? prs.map(pr => ({ pr })) : [], skipped: calls === 1 ? [] : prs.map(pr => ({ pr, why: 'held' })) }) };
  }) as unknown as typeof sh;
  const read = childResolve({ timeoutMs: 100, run }); // 출처: #45405 synthetic reader boundary
  const [a, b] = await Promise.all([read([1, 2]), read([2, 3])]);
  expect(a.cars.map(c => c.pr)).toEqual([1, 2]);
  expect(b.cars.map(c => c.pr)).toEqual([2, 3]);
  expect(calls).toBe(1);
  expect((await read([2])).skipped.map(s => s.why)).toEqual(['held']);
  expect(calls).toBe(2);
});
