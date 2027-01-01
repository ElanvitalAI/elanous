import { expect, test } from 'bun:test';
import { parseUnionSpec } from './schema.js';
import { runPattern } from './run.js';
import { readFileSync } from 'node:fs';
import { scanTsWaitLinesWithoutReason } from '../../../scripts/ratchets/wait-lines-reason.js';

test('the lease deadline wait carries a reason recognized by the real ratchet', () => {
  const source = readFileSync(new URL('./blackboard.ts', import.meta.url), 'utf8');
  expect(scanTsWaitLinesWithoutReason(source, 'src/kit/union-spec/blackboard.ts')).toEqual([]);
  const withoutReason = source.replace('              // Expire the active deadline so a silent member cannot hold the task forever.\n', '');
  expect(withoutReason).not.toBe(source);
  expect(scanTsWaitLinesWithoutReason(withoutReason, 'src/kit/union-spec/blackboard.ts').map(row => row.text)).toEqual([
    'timer = setTimeout(expireNow, Math.max(0, until - ports.now()));',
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
  expect(result.board).toEqual({ reason: 'done', results: { a: 'accepted' }, shared: [], timings: { a: { waitedSeconds: null, workedSeconds: null } } });
});
test('wall deadline is reported instead of a longer worker lease', async () => {
  const spec = board(['a'], '4s', 0);
  const result = await runPattern({ ...spec, spec: { ...spec.spec, budgets: { ...spec.spec.budgets, wall: '50ms' } } }, {
    now: Date.now, record() {}, async launch(_request, signal) {
      return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }));
    },
  });
  expect(result.board?.reason).toBe('failed');
  expect(result.board?.stuck).toEqual({ a: 'wall-time budget exhausted' });
});
test('waiting is separate from the lease and repeated notifications do not extend it', async () => {
  const attempts: string[] = [];
  const result = await runPattern(board(['a'], '120ms', 0), { now: Date.now, record() {}, async launch(_request, signal, lifecycle) {
    attempts.push('called'); lifecycle?.waiting(); lifecycle?.waiting();
    await Bun.sleep(160);
    lifecycle?.started(); lifecycle?.started();
    await Bun.sleep(20);
    return { ok: !signal?.aborted, output: '{"answer":"accepted"}' };
  } });
  expect(attempts).toEqual(['called']);
  expect(result.board?.results).toEqual({ a: 'accepted' });
  expect(result.board?.reason).toBe('done');
});
test('timings sum observed waiting and work across retries', async () => {
  let now = 1000;
  const result = await runPattern(board(['a'], '1s', 1), { now: () => now, record() {}, async launch(_request, _signal, lifecycle) {
    lifecycle?.waiting(); now += 120; lifecycle?.started(); now += 80;
    return now === 1200 ? { ok: false, output: '' } : { ok: true, output: '{"answer":"done"}' };
  } });
  expect(result.board?.reason).toBe('done');
  expect(result.board?.timings).toEqual({ a: { waitedSeconds: 0.24, workedSeconds: 0.16 } });
});
test('unreported start times are unknown and a wait without start has no work', async () => {
  let now = 1000;
  const noStart = await runPattern(board(['a'], '1s', 0), { now: () => now, record() {}, async launch(_request, _signal, lifecycle) {
    lifecycle?.waiting(); now += 300; return { ok: false, output: '' };
  } });
  expect(noStart.board?.timings).toEqual({ a: { waitedSeconds: 0.3, workedSeconds: 0 } });
  const legacy = await runPattern(board(['a'], '1s', 0), { now: () => now, record() {}, async launch() {
    now += 300; return { ok: true, output: '{"answer":"done"}' };
  } });
  expect(legacy.board?.timings).toEqual({ a: { waitedSeconds: null, workedSeconds: null } });
});
test('a started member cannot extend its lease by notifying start again', async () => {
  const result = await runPattern(board(['a'], '100ms', 0), { now: Date.now, record() {}, async launch(_request, signal, lifecycle) {
    lifecycle?.waiting(); lifecycle?.started();
    await Bun.sleep(65); lifecycle?.started();
    return await new Promise(resolve => signal?.addEventListener('abort', () => resolve({ ok: false, output: '' }), { once: true }));
  } });
  expect(result.board?.stuck).toEqual({ a: 'lease expired before the body answered' });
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
  expect(result.board).toEqual({ reason: 'failed', results: { independent: 'kept' }, shared: [], timings: { stuck: { waitedSeconds: null, workedSeconds: null }, independent: { waitedSeconds: null, workedSeconds: null }, waiter: { waitedSeconds: 0, workedSeconds: 0 } }, stuck: { stuck: 'lease expired before the body answered' }, blocked: { waiter: "blocked by 'stuck': lease expired before the body answered" } });
  expect(stopped).toBe(true);
});

test('run.ts has no static import of blackboard.js', () => {
  const source = readFileSync(new URL('./run.ts', import.meta.url), 'utf8');
  const staticImports = new Bun.Transpiler({ loader: 'ts' })
    .scanImports(source)
    .filter(item => item.kind === 'import-statement')
    .map(item => item.path);
  expect(staticImports).not.toContain('./blackboard.js');
});
test('an admission failure without a start is reported as no place', async () => {
  const result = await runPattern(board(['a'], '1s', 0), { now: Date.now, record() {}, async launch(_request, _signal, lifecycle) {
    lifecycle?.waiting();
    return { ok: false, output: '' };
  } });
  expect(result.board?.stuck?.a).toContain('no place');
});
