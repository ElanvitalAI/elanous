import { describe, expect, spyOn, test } from 'bun:test';
import { debug } from '../debug/log.js';
import {
  GovernedPrBatcher,
  isGithubGitRemote,
  runGithubRemoteCall,
  summarizeGithubCallerUsage,
} from './remote-call.js';

const call = {
  kind: 'rest' as const,
  caller: 'readPrFiles',
  route: 'repos/{owner}/{repo}/pulls/:number/files',
  method: 'GET',
  host: 'github.com',
};

describe('GithubRemoteCall', () => {
  test('loads the default debug logger through a dynamic import', async () => {
    const source = await Bun.file(new URL('./remote-call.ts', import.meta.url)).text();
    const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(source);
    expect(imports.filter(({ path }) => path === '../debug/log.js')).toEqual([
      { path: '../debug/log.js', kind: 'dynamic-import' },
    ]);
  });

  test('the default logger records completion and cannot replace the original error', async () => {
    const log = spyOn(debug, 'log').mockImplementation(() => { throw new Error('sink down'); });
    const failure = new Error('remote call failed');
    try {
      await expect(runGithubRemoteCall(call, async () => { throw failure; })).rejects.toBe(failure);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith('github.transport', 'complete', expect.objectContaining({ ok: false }));
    } finally {
      log.mockRestore();
    }
  });

  test('runs the original call and emits one completion with safe metadata', async () => {
    const events: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
    const times = [100, 115];
    const body = 'ghs_secret_response';
    const result = await runGithubRemoteCall(call, async () => body, {
      now: () => times.shift()!,
      status: () => 200,
      emit: (category, event, data) => events.push({ category, event, data }),
    });
    expect(result).toBe(body);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ category: 'github.transport', event: 'complete', data: {
      caller: 'readPrFiles', kind: 'rest', status: 200, ok: true, durationMs: 15, scopeId: 'unmeasured', retry: 'unmeasured',
    } });
    expect(JSON.stringify(events)).not.toContain(body);
  });

  test('records a failed call once and preserves the original error even if telemetry fails', async () => {
    const events: Array<Record<string, unknown>> = [];
    const failure = new Error('secret exception body');
    await expect(runGithubRemoteCall(call, async () => { throw failure; }, {
      status: () => 429,
      emit: (_category, _event, data) => { events.push(data); throw new Error('sink down'); },
    })).rejects.toBe(failure);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ status: 429, ok: false });
    expect(JSON.stringify(events)).not.toContain('secret exception body');
  });

  test('a failing clock cannot prevent the original call or replace its result', async () => {
    const events: Array<Record<string, unknown>> = [];
    const result = await runGithubRemoteCall(call, async () => 'original', {
      now: () => { throw new Error('clock down'); },
      emit: (_category, _event, data) => { events.push(data); },
    });
    expect(result).toBe('original');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ durationMs: 'unmeasured', retry: 'unmeasured', status: 'unmeasured', ok: true });
  });

  test('even an undefined thrown value is recorded as a failure', async () => {
    const events: Array<Record<string, unknown>> = [];
    let caught = false;
    try {
      await runGithubRemoteCall(call, async () => { throw undefined; }, {
        status: ({ failed }) => failed ? 0 : 200,
        emit: (_category, _event, data) => { events.push(data); },
      });
    } catch (error) {
      caught = true;
      expect(error).toBeUndefined();
    }
    expect(caught).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ ok: false, status: 0 });
  });

  test('excludes local Git fixtures from the remote denominator', () => {
    expect(isGithubGitRemote('https://github.com/acme/repo.git')).toBe(true);
    expect(isGithubGitRemote('git@github.com:acme/repo.git')).toBe(true);
    expect(isGithubGitRemote('ssh://git@ssh.github.com/acme/repo.git')).toBe(true);
    expect(isGithubGitRemote('/tmp/fixture.git')).toBe(false);
    expect(isGithubGitRemote('file:///tmp/fixture.git')).toBe(false);
    expect(isGithubGitRemote('file://github.com/fixture.git')).toBe(false);
    expect(isGithubGitRemote('git@localhost:fixture.git')).toBe(false);
  });

  test('batches PR queries, serves TTL cache hits, isolates scopes, and accounts per caller', async () => {
    let clock = 1000;
    const batches: Array<{ target: string; numbers: readonly number[]; fields: readonly string[]; auth?: string }> = [];
    const telemetry: Array<Record<string, unknown>> = [];
    let version = 1;
    const batcher = new GovernedPrBatcher(
      async (target, numbers, fields, scope) => {
        batches.push({ target, numbers, fields, ...(scope ? { auth: scope.auth } : {}) });
        return Object.fromEntries(numbers.map((n) => [n, { number: n, version }]));
      },
      {
        now: () => clock,
        ttlMs: 50,
        route: 'governed-pr-batch',
        emit: (_cat, _ev, data) => telemetry.push(data),
        status: ({ failed }) => (failed ? 500 : 200),
      },
    );

    const scopeA = { host: 'github.com', auth: 'acct-a' };
    const scopeB = { host: 'github.com', auth: 'acct-b' };

    const [p1, p1Shared, p2, p1ScopeB] = await Promise.all([
      batcher.readPr({ caller: 'steward', target: 'acme/app', quotaScope: scopeA, number: 11, fields: ['title', 'state', 'title'] }),
      batcher.readPr({ caller: 'judge', target: 'acme/app', quotaScope: scopeA, number: 11, fields: ['state', 'title'] }),
      batcher.readPr({ caller: 'land', target: 'acme/app', quotaScope: scopeA, number: 12, fields: ['state', 'title'] }),
      batcher.readPr({ caller: 'land', target: 'acme/app', quotaScope: scopeB, number: 11, fields: ['state', 'title'] }),
    ]);

    expect(p1).toEqual({ number: 11, version: 1 });
    expect(p1Shared).toEqual({ number: 11, version: 1 });
    expect(p2).toEqual({ number: 12, version: 1 });
    expect(p1ScopeB).toEqual({ number: 11, version: 1 });
    expect(batches).toEqual([
      { target: 'acme/app', numbers: [11, 12], fields: ['state', 'title'], auth: 'acct-a' },
      { target: 'acme/app', numbers: [11], fields: ['state', 'title'], auth: 'acct-b' },
    ]);
    expect(telemetry).toHaveLength(2);
    expect(telemetry[0]).toMatchObject({ kind: 'graphql', caller: 'steward', route: 'governed-pr-batch', host: 'github.com', scopeId: 'acct-a', status: 200, ok: true });

    // Within TTL: hits cache without invoking fetchPrs again.
    clock = 1049;
    expect(await batcher.readPr({ caller: 'judge', target: 'acme/app', quotaScope: scopeA, number: 12, fields: ['title', 'state'] })).toEqual({ number: 12, version: 1 });
    expect(batches).toHaveLength(2);

    // At TTL boundary: re-fetches fresh version.
    clock = 1050;
    version = 2;
    expect(await batcher.readPr({ caller: 'steward', target: 'acme/app', quotaScope: scopeA, number: 11, fields: ['title', 'state'] })).toEqual({ number: 11, version: 2 });
    expect(batches).toHaveLength(3);

    // Explicit invalidation evicts cached entries for the target only.
    version = 3;
    batcher.invalidate('acme/app');
    expect(await batcher.readPr({ caller: 'land', target: 'acme/app', quotaScope: scopeA, number: 11, fields: ['title', 'state'] })).toEqual({ number: 11, version: 3 });
    expect(batches).toHaveLength(4);

    expect(batcher.usageByCaller()).toEqual({
      steward: { caller: 'steward', executed: 2, batched: 0, cacheHit: 0, shared: 0, total: 2 },
      judge: { caller: 'judge', executed: 0, batched: 0, cacheHit: 1, shared: 1, total: 2 },
      land: { caller: 'land', executed: 2, batched: 1, cacheHit: 0, shared: 0, total: 3 },
    });
    expect(summarizeGithubCallerUsage([])).toEqual({});
  });

  test('propagates missing-PR and batch failures without poisoning cache', async () => {
    let calls = 0;
    const batcher = new GovernedPrBatcher(async (_target, numbers) => {
      calls += 1;
      if (calls === 1) throw new Error('upstream 502');
      return Object.fromEntries(numbers.filter((n) => n === 1).map((n) => [n, { number: n }]));
    });

    await expect(batcher.readPr({ caller: 'a', target: 'acme/app', number: 1, fields: ['title'] })).rejects.toThrow('upstream 502');
    const [ok, missing] = await Promise.allSettled([
      batcher.readPr({ caller: 'a', target: 'acme/app', number: 1, fields: ['title'] }),
      batcher.readPr({ caller: 'b', target: 'acme/app', number: 2, fields: ['title'] }),
    ]);
    expect(ok).toEqual({ status: 'fulfilled', value: { number: 1 } });
    expect(missing.status).toBe('rejected');
    expect((missing as PromiseRejectedResult).reason.message).toBe('Missing pull request 2');
    expect(batcher.usageByCaller()).toEqual({
      a: { caller: 'a', executed: 2, batched: 0, cacheHit: 0, shared: 0, total: 2 },
      b: { caller: 'b', executed: 0, batched: 1, cacheHit: 0, shared: 0, total: 1 },
    });
  });
});
