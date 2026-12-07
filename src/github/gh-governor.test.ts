import { expect, test } from 'bun:test';
import { GithubGovernor } from './gh-governor.js';
import { createFakeGh } from '../ux-sim/fake-gh.js';

test('executes one GitHub request for two identical reads and records the second caller cache hit', async () => {
  let calls = 0;
  const governor = new GithubGovernor({ read: async () => { calls++; return 'value'; }, readPrs: async () => ({}), mutate: async () => undefined });
  expect(await governor.read({ caller: 'first', target: 'github.com/o/r', key: 'issue/1', kind: 'rest' })).toBe('value');
  expect(await governor.read({ caller: 'second', target: 'github.com/o/r', key: 'issue/1', kind: 'rest' })).toBe('value');
  expect(calls).toBe(1);
  expect(governor.ledger).toEqual([{ caller: 'first', outcome: 'executed' }, { caller: 'second', outcome: 'cache-hit' }]);
});

test('shares in-flight reads and isolates targets', async () => {
  let calls = 0;
  let release!: (value: string) => void;
  const g = new GithubGovernor({ read: () => { calls++; return new Promise(resolve => { release = resolve; }); }, readPrs: async () => ({}), mutate: async () => undefined });
  const a = g.read({ caller: 'a', target: 'host/a', key: 'x', kind: 'rest' });
  const b = g.read({ caller: 'b', target: 'host/a', key: 'x', kind: 'rest' });
  expect(calls).toBe(1);
  release('shared');
  expect(await Promise.all([a, b])).toEqual(['shared', 'shared']);
  expect(g.ledger).toEqual([{ caller: 'a', outcome: 'executed' }, { caller: 'b', outcome: 'shared' }]);
  const c = g.read({ caller: 'c', target: 'host/b', key: 'x', kind: 'rest' });
  expect(calls).toBe(2);
  release('other');
  expect(await c).toBe('other');
});

test('batches compatible PR reads and attributes one execution without invented usage', async () => {
  const calls: unknown[] = [];
  const g = new GithubGovernor({ read: async () => null, mutate: async () => null, readPrs: async (target, numbers, fields) => { calls.push([target, numbers, fields]); return { 7: { title: 'seven' }, 9: { title: 'nine' } }; } });
  const a = g.readPr({ caller: 'a', target: 'host/repo', number: 7, fields: ['title', 'number'] });
  const b = g.readPr({ caller: 'b', target: 'host/repo', number: 9, fields: ['number', 'title'] });
  expect(await Promise.all([a, b])).toEqual([{ title: 'seven' }, { title: 'nine' }]);
  expect(calls).toEqual([['host/repo', [7, 9], ['number', 'title']]]);
  expect(await g.readPr({ caller: 'c', target: 'host/repo', number: 7, fields: ['title', 'number'] })).toEqual({ title: 'seven' });
  expect(g.ledger).toEqual([{ caller: 'a', outcome: 'executed' }, { caller: 'b', outcome: 'batched' }, { caller: 'c', outcome: 'cache-hit' }]);
});

test('successful mutation invalidates cached and in-flight reads only for its target', async () => {
  let calls = 0;
  let finish!: (value: string) => void;
  const g = new GithubGovernor({ read: async () => { calls++; if (calls === 1) return new Promise(resolve => { finish = resolve; }); return 'fresh'; }, readPrs: async () => ({}), mutate: async () => 'updated' });
  const req = { caller: 'reader', target: 'repo', key: 'x', kind: 'rest' as const };
  const old = g.read(req);
  expect(await g.mutate({ ...req, caller: 'writer' })).toBe('updated');
  expect(await g.read(req)).toBe('fresh');
  finish('stale');
  expect(await old).toBe('stale');
  expect(await g.read(req)).toBe('fresh');
  expect(calls).toBe(2);
});

test('exhausted quota holds its kind until reset, without estimating usage', async () => {
  let now = 1999;
  let calls = 0;
  const g = new GithubGovernor({ read: async () => { calls++; return 'ok'; }, readPrs: async () => ({}), mutate: async () => null }, { now: () => now });
  // 출처: #43058 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  g.setRateWindow('repo', { at: 1000, core: { limit: 5000, remaining: 0, reset: 2 }, graphql: { limit: 5000, remaining: 3, reset: 2 } });
  const req = { caller: 'a', target: 'repo', key: 'x', kind: 'rest' as const };
  await expect(g.read(req)).rejects.toThrow('quota 0/5000');
  expect(calls).toBe(0);
  expect(await g.read({ ...req, caller: 'b', kind: 'graphql' })).toBe('ok');
  now = 2000;
  expect(await g.read(req)).toBe('ok');
  expect(calls).toBe(2);
  expect(g.ledger).toEqual([{ caller: 'b', outcome: 'executed' }, { caller: 'a', outcome: 'executed' }]);
});

test('mutation evicts an already cached result but a failed mutation does not', async () => {
  let value = 'old';
  let calls = 0;
  let fail = true;
  const g = new GithubGovernor({ read: async () => { calls++; return value; }, readPrs: async () => ({}), mutate: async () => { if (fail) throw new Error('failed'); value = 'new'; } });
  const req = { caller: 'r', target: 'repo', key: 'x', kind: 'rest' as const };
  expect(await g.read(req)).toBe('old');
  await expect(g.mutate(req)).rejects.toThrow('failed');
  expect(await g.read(req)).toBe('old');
  fail = false;
  await g.mutate(req);
  expect(await g.read(req)).toBe('new');
  expect(calls).toBe(2);
});

test('a failed batch records one execution and permits retry', async () => {
  let calls = 0;
  const g = new GithubGovernor({ read: async () => null, mutate: async () => null, readPrs: async () => { calls++; if (calls === 1) throw new Error('transport failed'); return { 1: 'ok' }; } });
  const a = g.readPr({ caller: 'a', target: 'repo', number: 1, fields: ['title'] });
  const b = g.readPr({ caller: 'b', target: 'repo', number: 2, fields: ['title'] });
  expect((await Promise.allSettled([a, b])).map(x => x.status)).toEqual(['rejected', 'rejected']);
  expect(g.ledger).toEqual([{ caller: 'a', outcome: 'executed' }, { caller: 'b', outcome: 'batched' }]);
  expect(await g.readPr({ caller: 'c', target: 'repo', number: 1, fields: ['title'] })).toBe('ok');
  expect(calls).toBe(2);
});

test('uses the existing fake GitHub device for batched reads and mutation invalidation', async () => {
  const gh = createFakeGh({ repository: 'acme/widget', prs: [
    { number: 7, title: 'seven', branch: 'a', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    { number: 9, title: 'nine', branch: 'b', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
  ] });
  const governor = new GithubGovernor({
    read: async () => null,
    readPrs: async (_target, numbers) => {
      const pulls = JSON.parse(gh.api(['api', '/repos/acme/widget/pulls?state=open'])) as { number: number; title: string }[];
      return Object.fromEntries(pulls.filter(pr => numbers.includes(pr.number)).map(pr => [pr.number, { title: pr.title }]));
    },
    mutate: async () => gh.api(['pr', 'edit', '7', '--title', 'updated']),
  });
  const pr = (caller: string, number: number) => ({ caller, target: 'github.com/acme/widget', number, fields: ['title'] });
  expect(await Promise.all([governor.readPr(pr('a', 7)), governor.readPr(pr('b', 9))])).toEqual([{ title: 'seven' }, { title: 'nine' }]);
  expect(gh.calls.length).toBe(1);
  expect(await governor.readPr(pr('c', 7))).toEqual({ title: 'seven' });
  await governor.mutate({ caller: 'writer', target: 'github.com/acme/widget', key: 'pr/7', kind: 'graphql' });
  expect(await governor.readPr(pr('d', 7))).toEqual({ title: 'updated' });
  expect(gh.calls.length).toBe(3);
  expect(governor.ledger).toEqual([{ caller: 'a', outcome: 'executed' }, { caller: 'b', outcome: 'batched' }, { caller: 'c', outcome: 'cache-hit' }, { caller: 'writer', outcome: 'executed' }, { caller: 'd', outcome: 'executed' }]);
});

test('cache expires at the TTL boundary', async () => {
  let now = 1000;
  let calls = 0;
  const g = new GithubGovernor({ read: async () => ++calls, readPrs: async () => ({}), mutate: async () => null }, { now: () => now, ttlMs: 10 });
  const req = { caller: 'reader', target: 'repo', key: 'x', kind: 'rest' as const };
  expect(await g.read(req)).toBe(1);
  now = 1009;
  expect(await g.read(req)).toBe(1);
  now = 1010;
  expect(await g.read(req)).toBe(2);
  expect(g.ledger).toEqual([{ caller: 'reader', outcome: 'executed' }, { caller: 'reader', outcome: 'cache-hit' }, { caller: 'reader', outcome: 'executed' }]);
});

test('exhausted GraphQL quota also blocks mutations until reset', async () => {
  let now = 2999;
  let calls = 0;
  const g = new GithubGovernor({ read: async () => null, readPrs: async () => ({}), mutate: async () => ++calls }, { now: () => now });
  // 출처: #43058 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  g.setRateWindow('repo', { at: 1000, core: null, graphql: { limit: 5000, remaining: 0, reset: 3 } });
  const req = { caller: 'writer', target: 'repo', key: 'x', kind: 'graphql' as const };
  await expect(g.mutate(req)).rejects.toThrow('quota 0/5000');
  expect(calls).toBe(0);
  expect(g.ledger).toEqual([]);
  now = 3000;
  expect(await g.mutate(req)).toBe(1);
  expect(g.ledger).toEqual([{ caller: 'writer', outcome: 'executed' }]);
});

test('quota snapshots isolate host and auth while sharing across repositories', async () => {
  const calls: string[] = [];
  const g = new GithubGovernor({ read: async r => { calls.push(r.target); return 'ok'; }, readPrs: async () => ({}), mutate: async () => null }, { now: () => 1000 });
  // 출처: #43058 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  const exhausted = { at: 1000, core: { limit: 5000, remaining: 0, reset: 2 }, graphql: null };
  // 출처: #43058 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  const available = { at: 1000, core: { limit: 5000, remaining: 5, reset: 2 }, graphql: null };
  const a = { host: 'github.com', auth: 'account-a' };
  const b = { host: 'github.com', auth: 'account-b' };
  const c = { host: 'enterprise.example', auth: 'account-a' };
  g.setRateWindow(a, exhausted);
  g.setRateWindow(b, available);
  const request = { caller: 'reader', target: 'github.com/o/r', key: 'x', kind: 'rest' as const, quotaScope: a };
  await expect(g.read(request)).rejects.toThrow('quota 0/5000');
  await expect(g.read({ ...request, target: 'github.com/o/other' })).rejects.toThrow('quota 0/5000');
  expect(await g.read({ ...request, quotaScope: b })).toBe('ok');
  expect(await g.read({ ...request, target: 'enterprise.example/o/r', quotaScope: c })).toBe('ok');
  expect(calls).toEqual(['github.com/o/r', 'enterprise.example/o/r']);
});

test('failed PR batch can be retried immediately by the same caller', async () => {
  let calls = 0;
  const g = new GithubGovernor({ read: async () => null, mutate: async () => null, readPrs: async () => { if (++calls === 1) throw new Error('first failure'); return { 1: 'ok' }; } });
  const req = { caller: 'reader', target: 'repo', number: 1, fields: ['title'] };
  try { await g.readPr(req); } catch (error) { expect((error as Error).message).toBe('first failure'); }
  expect(await g.readPr(req)).toBe('ok');
  expect(calls).toBe(2);
});

test('scoped PR cache and mutation gate do not cross authentication boundaries', async () => {
  let reads = 0;
  let writes = 0;
  const g = new GithubGovernor({ read: async () => null, readPrs: async () => ({ 1: ++reads }), mutate: async () => ++writes }, { now: () => 1000 });
  const a = { host: 'github.com', auth: 'a' };
  const b = { host: 'github.com', auth: 'b' };
  const pr = { caller: 'reader', target: 'github.com/o/r', quotaScope: b, number: 1, fields: ['title'] };
  expect(await g.readPr(pr)).toBe(1);
  // 출처: #43058 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  g.setRateWindow(a, { at: 1000, core: null, graphql: { limit: 5000, remaining: 0, reset: 2 } });
  await expect(g.readPr({ ...pr, quotaScope: a })).rejects.toThrow('quota 0/5000');
  await expect(g.mutate({ caller: 'writer', target: pr.target, quotaScope: a, key: 'x', kind: 'graphql' })).rejects.toThrow('quota 0/5000');
  expect(await g.readPr(pr)).toBe(1);
  expect(await g.mutate({ caller: 'writer', target: pr.target, quotaScope: b, key: 'x', kind: 'graphql' })).toBe(1);
  expect(reads).toBe(1);
  expect(writes).toBe(1);
});

test('passes each gated authentication scope to its separate PR batch device call', async () => {
  const calls: unknown[] = [];
  const g = new GithubGovernor({
    read: async () => null,
    mutate: async () => null,
    readPrs: async (...args: [string, readonly number[], readonly string[], { host: string; auth: string } | undefined]) => {
      calls.push(args);
      return { 7: args[3]?.auth };
    },
  });
  const a = { host: 'github.com', auth: 'account-a' };
  const b = { host: 'github.com', auth: 'account-b' };
  const base = { caller: 'reader', target: 'github.com/o/r', number: 7, fields: ['title'] };
  expect(await Promise.all([g.readPr({ ...base, quotaScope: a }), g.readPr({ ...base, quotaScope: b })])).toEqual(['account-a', 'account-b']);
  expect(calls).toEqual([
    ['github.com/o/r', [7], ['title'], { host: 'github.com', auth: 'account-a' }],
    ['github.com/o/r', [7], ['title'], { host: 'github.com', auth: 'account-b' }],
  ]);
});
