import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-FIX-PR-DEDUPE-PROOF.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { admitRepairs, cleanup, repairIo, repairKey, publishRepair } from '../../../land-graph/train/repair-pr.js';

test('LAND reports through placement, publication, harvest and landing', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'repair-'));
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('a repair whose pre-push checks outlast one git read is still pushed', () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-push-')), remote = join(root, 'remote.git'), repo = join(root, 'repo');
  try {
    const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    git('init', '-q', '--bare', remote); git('init', '-q', repo);
    git('-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'repair');
    git('-C', repo, 'remote', 'add', 'origin', remote);
    writeFileSync(join(repo, '.git/hooks/pre-push'), '#!/bin/sh\nsleep 2\n', { mode: 0o755 });
    // Every git call of this runner may take one second, unless its caller says more. The hook above takes two.
    const timeoutMs = 1_000; // 출처: #51341 — a push needs longer than one git read; here one second against the hook's two
    const head = repairIo(repo, undefined, gitAt(repo, { timeoutMs })).push('fleet/main-red-slow');
    expect(git('-C', remote, 'rev-parse', 'fleet/main-red-slow')).toBe(head);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000); // not-policy: a slow test host

test('count in-flight missions and not open PRs, preserve distinct name-diff keys', () => {
  const a = repairKey('a.test.ts > first'), b = repairKey('a.test.ts > second');
  expect(a).not.toBe(b);
  expect(a).not.toBe(repairKey('b.test.ts > first'));
  const p = { number: 1, head: 'head', body: '', branch: 'fleet/main-red-old', draft: true };
  const admit = admitRepairs([p, { ...p, number: 3 }], [a], 2);
  expect([admit(a), admit(b), admit(b), admit('third')]).toEqual([false, true, false, false]);
  const fail = (): never => { throw Error('Unexpected write'); };
  expect(() => publishRepair(a, '', { open: () => [p], check: fail, push: fail, close: fail, create: fail })).toThrow('Unexpected write'); // #54271: an open PR of another failure stops no new one
  expect(cleanup([p, { ...p, number: 2 }], [])).toEqual([]);
  expect(cleanup([p, { ...p, number: 2 }], ['1,2'])[0]?.p.number).toBe(2);
  expect(() => cleanup([p], ['1,1'])).toThrow('Overlapping');
});
