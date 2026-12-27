import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';
import { readFileSync } from 'node:fs';
import { scanTsWaitLinesWithoutReason } from '../../../scripts/ratchets/wait-lines-reason.js';

test('the lease deadline wait carries a reason recognized by the real ratchet', () => {
  const source = readFileSync(new URL('./blackboard.ts', import.meta.url), 'utf8');
  expect(scanTsWaitLinesWithoutReason(source, 'src/kit/union-spec/blackboard.ts')).toEqual([]);
  const withoutReason = source.replace('            // Expire this lease at its deadline so another worker can reclaim a stalled task.\n', '');
  expect(withoutReason).not.toBe(source);
  expect(scanTsWaitLinesWithoutReason(withoutReason, 'src/kit/union-spec/blackboard.ts').map(row => row.text)).toEqual([
    'timer = setTimeout(() => { expired = true; controller.abort(); resolve(null); }, Math.max(0, until - ports.now()));',
  ]);
});

function board(tasks: unknown[], claimFor = '400ms', retry = 1) {
  const s = parseUnionSpec(JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'board' }, spec: {
    goal: 'synthetic', bodies: { a: { needs: { verbs: ['make'] } }, b: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'blackboard', tasks, workers: [{ name: 'w1', body: 'a' }, { name: 'w2', body: 'b' }], claimFor },
    // 출처: 내부 문서 `UNION-SPEC` — fixture permits two workers and one retry within a bounded run.
    budgets: { wall: '2s', members: 2, gbHours: 1, pace: { maxShare: 1 } }, failure: { retry, ladderUp: 0 },
  } }));
  if (Array.isArray(s)) throw Error(JSON.stringify(s)); return s;
}
// The lease is long enough that a busy server still answers the second try inside it.
test('lost lease is reclaimed by another worker and late answer cannot overwrite', async () => {
  let calls = 0; let finish: ((v: {ok: boolean; output: string}) => void) | undefined;
  const seen: string[] = [];
  const result = await runPattern(board(['a']), { now: Date.now, record() {}, async launch({ needs }) {
    seen.push(needs.verbs[0]!); calls++;
    if (calls === 1) return await new Promise(resolve => { finish = resolve; });
    finish!({ ok: true, output: '{"answer":"late","shared":[]}' });
    return { ok: true, output: '{"answer":"accepted","shared":[]}' };
  } });
  expect(seen).toEqual(['make', 'verify']);
  expect(result.board).toEqual({ reason: 'done', results: { a: 'accepted' }, shared: [] });
});
test('dependencies and shared findings reach later worker after acceptance', async () => {
  const prompts: string[] = [];
  const result = await runPattern(board(['a', { name: 'b', waitsFor: ['a'] }], '1s'), { now: Date.now, record() {}, async launch({ task }) {
    prompts.push(task.prompt);
    return { ok: true, output: JSON.stringify(prompts.length === 1 ? { answer: 'first', shared: ['api_key=abcdefghijk'] } : { answer: 'second' }) };
  } });
  expect(result.endReason).toBe('done');
  expect(prompts[1]).toContain('first'); expect(prompts[1]).toContain('api_key=***'); expect(prompts[1]).not.toContain('abcdefghijk');
  expect(result.board?.shared).toEqual(['api_key=***']);
});
test('a stuck task keeps independent results and blocks only its dependents', async () => {
  let release: ((value: { ok: boolean; output: string }) => void) | undefined;
  let stopped = false;
  const result = await runPattern(board(['stuck', 'independent', { name: 'waiter', waitsFor: ['stuck'] }], '400ms', 0), {
    now: Date.now, record() {}, async launch({ task }, signal) {
      if (task.taskId === 'board-1-1') return await new Promise(resolve => { release = resolve; signal?.addEventListener('abort', () => { stopped = true; }, { once: true }); });
      return { ok: true, output: JSON.stringify({ answer: 'kept' }) };
    },
  });
  release!({ ok: true, output: '{"answer":"late"}' });
  expect(result.board).toEqual({ reason: 'failed', results: { independent: 'kept' }, shared: [], stuck: { stuck: 'lease expired before the body answered' }, blocked: { waiter: "blocked by 'stuck': lease expired before the body answered" } });
  expect(stopped).toBe(true);
});
