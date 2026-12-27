import { describe, expect, test } from 'bun:test';
import { loadRetryPolicy, retryOfficeRollout, type RolloutPC, type RolloutRetryPort } from './retry.js';

function fixture(pcs: RolloutPC[]) {
  let stored = structuredClone(pcs);
  let interrupt = false;
  let laterError = false;
  const calls: string[] = [];
  const port: RolloutRetryPort = {
    async withIdleRun(_handle, work) { return { value: await work(structuredClone(stored)) }; },
    async save(pc) {
      stored = stored.map(row => row.handle === pc.handle ? structuredClone(pc) : row);
      if (interrupt && pc.state === 'needs-human') throw new Error('interrupted after save');
    },
    async resume(handle, stages, receipt) {
      calls.push(handle);
      if (handle === 'first') {
        await receipt('install', { state: 'failed', reason: 'latest-failure' });
        throw new Error('failed after receipt');
      }
      if (laterError) throw new Error('later PC exception');
      for (const stage of stages) await receipt(stage, { state: 'complete' });
    },
    observe() {},
  };
  return { port, calls, read: () => structuredClone(stored), interrupt: (v: boolean) => { interrupt = v; }, laterError: (v: boolean) => { laterError = v; } };
}

function pc(handle: string, retries: number, reason = 'old'): RolloutPC {
  return { handle, retries, state: 'failed', lastReason: reason, receipts: {} };
}

describe('retry handoff durability', () => {
  test('saved failed receipt followed by rejection hands off latest reason and continues', async () => {
    const f = fixture([pc('first', loadRetryPolicy().maxRetriesPerPC - 1), pc('second', 0)]);
    expect(await retryOfficeRollout('rollout', f.port)).toEqual({ refused: false, retried: 2, cards: [{ kind: 'needs-human', pcHandle: 'first', reason: 'latest-failure' }] });
    expect(f.calls).toEqual(['first', 'second']);
    expect(f.read().map(row => row.state)).toEqual(['needs-human', 'complete']);
    expect((await retryOfficeRollout('rollout', f.port)).cards).toEqual([{ kind: 'needs-human', pcHandle: 'first', reason: 'latest-failure' }]);
  });

  test('card survives interruption after handoff save', async () => {
    const f = fixture([pc('first', loadRetryPolicy().maxRetriesPerPC, 'saved-reason')]);
    f.interrupt(true);
    await expect(retryOfficeRollout('rollout', f.port)).rejects.toThrow('interrupted after save');
    expect(f.read()[0]?.state).toBe('needs-human');
    f.interrupt(false);
    expect((await retryOfficeRollout('rollout', f.port)).cards).toEqual([{ kind: 'needs-human', pcHandle: 'first', reason: 'saved-reason' }]);
  });

  test('card survives a later PC exception and unexpected exceptions propagate', async () => {
    const f = fixture([pc('first', loadRetryPolicy().maxRetriesPerPC, 'saved-reason'), pc('second', 0)]);
    f.laterError(true);
    await expect(retryOfficeRollout('rollout', f.port)).rejects.toThrow('later PC exception');
    expect(f.read()[0]?.state).toBe('needs-human');
    f.laterError(false);
    expect((await retryOfficeRollout('rollout', f.port)).cards).toEqual([{ kind: 'needs-human', pcHandle: 'first', reason: 'saved-reason' }]);
  });
});
