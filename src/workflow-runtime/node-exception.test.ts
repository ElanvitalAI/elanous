import { describe, expect, test } from 'bun:test';
import { normalizeNodeException } from './node-exception.js';

describe('node exception normalization', () => {
  test('keeps a successful result unchanged', async () => {
    const result = { ok: true, output: 'ok', durationMs: 1 };
    expect(await normalizeNodeException(async () => result)).toBe(result);
  });
  test('converts an asynchronous rejection into a failure', async () => {
    const result = await normalizeNodeException(() => Promise.reject(new Error('async failure')));
    expect(result.ok).toBe(false);
    expect(result.error).toBe('async failure');
  });
  test('converts a synchronous throw to a failure', async () => {
    const result = await normalizeNodeException(() => { throw new Error('sync failure'); });
    expect(result.ok).toBe(false);
    expect(result.error).toBe('sync failure');
  });
  test('converts thrown Error and non-Error values to failures', async () => {
    for (const thrown of [new Error('boom'), 'boom']) {
      const result = await normalizeNodeException(async () => { throw thrown; });
      expect(result.ok).toBe(false);
      expect(result.error).toBe('boom');
      // 출처: 내부 문서 `GRAPH-SCHEDULER` §2 — 실행 시간은 음수가 아니다(측정값 하한)
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    }
  });
});
