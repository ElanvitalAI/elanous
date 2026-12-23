import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  currentGitLimiterCap,
  extractGatedGitSubcommand,
  extractGatedGitSubcommandFromShellLine,
  getGitLimiterStats,
  isGuardianMemoryPressure,
  loadHarnessGitParallelPolicy,
  resetGitLimiterForTest,
  setGitLimiterMemoryPressureForTest,
  withGitLimiter,
  withGitLimiterForArgv,
  withGitLimiterPatrolStatePath,
} from './git-limiter.js';

describe('HARNESS-GIT-PARALLEL-CAP (git-limiter)', () => {
  let tempDir: string;

  beforeEach(() => {
    resetGitLimiterForTest();
    tempDir = mkdtempSync(join(tmpdir(), 'git-limiter-test-'));
  });

  afterEach(() => {
    resetGitLimiterForTest();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test('loads host policy values from graphs/policies/harness-git-parallel.yaml', () => {
    const policy = loadHarnessGitParallelPolicy();
    expect(policy.defaultConcurrency).toBe(3); // 출처: graphs/policies/harness-git-parallel.yaml default_concurrency
    expect(policy.pressureConcurrency).toBe(1); // 출처: graphs/policies/harness-git-parallel.yaml pressure_concurrency
    expect(policy.pressureStaleMin).toBe(30); // 출처: graphs/policies/harness-git-parallel.yaml pressure_stale_min
    expect(policy.gatedSubcommands).toEqual(expect.arrayContaining(['grep', 'fetch', 'log']));
  });

  test('extracts gated git subcommands across global flags and ignores non-gated ones', () => {
    expect(extractGatedGitSubcommand(['git', 'grep', '-n', 'foo'])).toBe('grep');
    expect(extractGatedGitSubcommand(['/usr/bin/git', '-C', '/repo', '--no-optional-locks', 'fetch', 'origin'])).toBe('fetch');
    expect(extractGatedGitSubcommand(['git', '-c', 'core.pager=cat', '--git-dir=/tmp/.git', 'log', '-1'])).toBe('log');
    expect(extractGatedGitSubcommand(['git.exe', 'grep', 'bar'])).toBe('grep');
    expect(extractGatedGitSubcommand(['git', 'status'])).toBeNull();
    expect(extractGatedGitSubcommand(['git', 'rev-parse', 'HEAD'])).toBeNull();
    expect(extractGatedGitSubcommand(['rg', 'grep'])).toBeNull();
    expect(extractGatedGitSubcommand(['git', '--', 'grep'])).toBeNull();

    expect(extractGatedGitSubcommandFromShellLine('git grep -n foo')).toBe('grep');
    expect(extractGatedGitSubcommandFromShellLine('cd /tmp && git -C repo fetch origin')).toBe('fetch');
    expect(extractGatedGitSubcommandFromShellLine('git status --porcelain')).toBeNull();
  });

  test('caps 54 concurrent git greps at policy defaultConcurrency and returns all results', async () => {
    const policy = loadHarnessGitParallelPolicy();
    setGitLimiterMemoryPressureForTest(() => false);

    let active = 0;
    let peakActive = 0;
    const results = await Promise.all(
      Array.from({ length: 54 }, (_, i) =>
        withGitLimiterForArgv(['git', 'grep', `term_${i}`], async () => {
          active += 1;
          if (active > peakActive) peakActive = active;
          await new Promise((r) => setTimeout(r, 4));
          active -= 1;
          return `match_${i}`;
        }),
      ),
    );

    expect(results).toHaveLength(54);
    expect(results[0]).toBe('match_0');
    expect(results[53]).toBe('match_53');
    expect(peakActive).toBe(policy.defaultConcurrency);

    const stats = getGitLimiterStats();
    expect(stats.active).toBe(0);
    expect(stats.queued).toBe(0);
    expect(stats.maxObservedActive).toBe(policy.defaultConcurrency);
    expect(stats.totalStarted).toBe(54);
    expect(stats.totalQueued).toBe(54 - policy.defaultConcurrency);
  });

  test('drops concurrency to 1 when guardian reports fresh memory pressure, ignores stale/absent state', async () => {
    const policy = loadHarnessGitParallelPolicy();
    const statePath = join(tempDir, 'state.json');

    // Missing file -> not under pressure
    expect(isGuardianMemoryPressure({ statePath })).toBe(false);
    expect(currentGitLimiterCap({ statePath })).toEqual({ cap: policy.defaultConcurrency, pressure: false });

    // Corrupt file -> fail-safe to default cap (never 0 or throw)
    writeFileSync(statePath, '{corrupt json');
    expect(isGuardianMemoryPressure({ statePath })).toBe(false);

    // Fresh memory-warn finding -> drops to pressureConcurrency (1)
    const now = Date.now();
    const freshIso = new Date(now - 60_000).toISOString();
    writeFileSync(statePath, JSON.stringify({
      active: { 'memory-warn:host-a': freshIso },
      idleSince: {},
      lastTick: { at: freshIso, mode: 'live', findings: [{ key: 'memory-warn:host-a', rule: 'memory-warn', subject: 'host-a', severity: 'warn', detail: 'free 20%' }], vm: [] },
    }));
    expect(isGuardianMemoryPressure({ statePath, now })).toBe(true);
    expect(currentGitLimiterCap({ statePath, now })).toEqual({ cap: policy.pressureConcurrency, pressure: true });

    let active = 0;
    let peakActive = 0;
    await withGitLimiterPatrolStatePath(statePath, () =>
      Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          withGitLimiter('grep', async () => {
            active += 1;
            if (active > peakActive) peakActive = active;
            await new Promise((r) => setTimeout(r, 3));
            active -= 1;
            return i;
          }),
        ),
      ),
    );
    expect(peakActive).toBe(1);

    // Stale finding -> ignored
    const staleIso = new Date(now - (policy.pressureStaleMin + 5) * 60_000).toISOString();
    writeFileSync(statePath, JSON.stringify({
      active: { 'memory-low:host-a': staleIso },
      idleSince: {},
      lastTick: { at: staleIso, mode: 'live', findings: [{ key: 'memory-low:host-a', rule: 'memory-low', subject: 'host-a', severity: 'critical', detail: 'old' }], vm: [] },
    }));
    expect(isGuardianMemoryPressure({ statePath, now })).toBe(false);
  });

  test('releases slot on error and cancels queued waiter cleanly on AbortSignal', async () => {
    setGitLimiterMemoryPressureForTest(() => true); // cap = 1

    const controller = new AbortController();
    let releaseFirst!: () => void;
    const firstDone = withGitLimiter('fetch', () => new Promise<string>((resolve) => {
      releaseFirst = () => resolve('first');
    }));

    const failing = withGitLimiter('grep', async () => {
      throw new Error('boom');
    });

    const aborted = withGitLimiter('log', async () => 'never', { signal: controller.signal });
    controller.abort();

    await expect(aborted).rejects.toThrow();
    releaseFirst();
    expect(await firstDone).toBe('first');
    await expect(failing).rejects.toThrow('boom');

    // Limiter is healthy after error + abort
    const after = await withGitLimiter('grep', async () => 'ok');
    expect(after).toBe('ok');
    expect(getGitLimiterStats().active).toBe(0);
    expect(getGitLimiterStats().queued).toBe(0);
  });
});
