import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { debug } from '../../debug/log.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { runLatestRefreshTimeout, simWorldScenarios } from '../../ux-sim/sim-world/supervisors/latest-refresh-timeout-unreadable.js';

test('LATEST-REFRESH-TIMEOUT-UNREADABLE · two timeouts leave train intake readable with one warning', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-timeout-`);
  const log = spyOn(debug, 'log').mockImplementation(() => {});
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const warnings = log.mock.calls.filter(([category, event, , opts]) =>
      category === 'gh.governor' && event === 'latest-refresh-timeout' && opts?.level === 'warn');
    expect(warnings).toHaveLength(1);
  } finally {
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an incomplete retry keeps the published heads and uses their immutable diff range', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-partial-`);
  try {
    const result = await runLatestRefreshTimeout(root, 'partial');
    expect(result.attempts.map(attempt => attempt.refs)).toEqual([2, 1, 1]);
    expect(result.heads).toEqual([result.head, result.head]);
    expect([...new Set(result.diffRanges)]).toEqual([`${result.main}...${result.head}`]);
    expect(result.refreshed.state.lastOkAt).toBe(result.seeded.state.lastOkAt);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('all smaller batches must succeed before publishing the updated heads', async () => {
  const root = mkdtempSync(`${tmpdir()}/latest-refresh-retry-`);
  try {
    const result = await runLatestRefreshTimeout(root, 'success');
    expect(result.attempts.map(attempt => attempt.refs)).toEqual([2, 1, 1]);
    expect(result.heads).toEqual([result.updatedHead, result.updatedHead]);
    expect(result.refreshed.state.lastOkAt).toBeGreaterThan(result.seeded.state.lastOkAt!);
    expect(result.refreshed.state.lastFailure).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
