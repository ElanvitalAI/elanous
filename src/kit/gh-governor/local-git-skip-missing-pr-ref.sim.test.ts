import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { runMissingPrRef, simWorldScenarios } from '../../ux-sim/sim-world/supervisors/local-git-skip-missing-pr-ref.js';
import { missingPullRefs } from './open-pr-snapshot.js';

const withRoot = async (fn: (root: string) => Promise<void>) => {
  const root = mkdtempSync(join(tmpdir(), 'local-git-missing-ref-'));
  try { await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('LOCAL-GIT-SKIP-MISSING-PR-REF scene · 1 missing ref + 3 served → 3 refreshed · intake reads them · one warning', async () => {
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    let observation: Record<string, unknown> | undefined;
    await withRoot(async (root) => {
      const ctx = {
        universeRoot: root,
        recorder: { event(_name: string, data: unknown) { observation = data as Record<string, unknown>; } },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    });
    expect(observation?.fetches).toEqual([[101, 102, 103, 104], [101, 102, 104]]);
    expect(observation?.heads).toEqual([
      '3333333333333333333333333333333333333333',
      '3333333333333333333333333333333333333333',
      '3333333333333333333333333333333333333333',
      '3333333333333333333333333333333333333333',
    ]);
    expect(observation?.skipped).toEqual([103]);
    const warnings = log.mock.calls.filter(([category, event, , opts]) =>
      category === 'gh.governor' && event === 'latest-refresh-missing-pr-ref' && opts?.level === 'warn');
    expect(warnings).toHaveLength(1);
    expect((warnings[0]![2] as { prs: number[] }).prs).toEqual([103]);
  } finally { log.mockRestore(); }
});

test('two missing refs (git names only the first per run) → both dropped · the rest refreshed', () => withRoot(async (root) => {
  const r = await runMissingPrRef(root, { missing: [102, 104] });
  expect(r.refreshed.ok).toBe(true);
  expect(r.fetches.map(f => f.join())).toEqual(['101,102,103,104', '101,103,104', '101,103']);
  if (r.refreshed.ok) expect(r.refreshed.missingPrs).toEqual([102, 104]);
  expect(r.refreshed.state.prHeads['101']).toBe(r.newHead);
  expect(r.refreshed.state.prHeads['103']).toBe(r.newHead);
  expect(r.refreshed.state.prHeads['102']).toBeUndefined();
  expect(r.missingLocalRef).toBe(true); // r1 edge: both dropped PRs' stale local refs are gone (readLocalPrHead → missing-ref)
}));

test('a fault that is not a missing ref keeps the old fail-safe: heads kept · lastOkAt not advanced · reason recorded', () => withRoot(async (root) => {
  const r = await runMissingPrRef(root, { missing: [], otherFailure: 'fatal: unable to access remote: Could not resolve host' });
  expect(r.refreshed.ok).toBe(true);
  expect(r.refreshed.state.lastOkAt).toBe(r.seeded.state.lastOkAt);
  expect(r.refreshed.state.lastFailure?.reason).toContain('Could not resolve host');
  expect(r.refreshed.state.prHeads['101']).toBe(r.oldHead);
  expect(r.missingLocalRef).toBe(true); // no PR was dropped (missing: []) → every local PR ref stays
}));

test('missingPullRefs reads only refs/pull/<N>/head misses', () => {
  expect(missingPullRefs("fatal: couldn't find remote ref refs/pull/46436/head\n")).toEqual([46436]);
  expect(missingPullRefs("fatal: couldn't find remote ref refs/heads/main\n")).toEqual([]);
  expect(missingPullRefs("fatal: couldn't find remote ref refs/pull/46436/head-extra\n")).toEqual([]);
  expect(missingPullRefs("fatal: couldn't find remote ref refs/pull/46436/head/subref\n")).toEqual([]);
  expect(missingPullRefs('fatal: unable to access remote')).toEqual([]);
});
