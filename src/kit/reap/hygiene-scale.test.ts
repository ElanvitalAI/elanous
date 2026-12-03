// CRON-WT-HYGIENE-PAGE-BOUND (0.4.4) — done-when scale evidence.
// Injects a synthetic 1.8k-entry shared-repo `git worktree list --porcelain` registry
// (mixing expired/fresh scratchpad paths with normal stale/recent worktrees) through the
// SAME production function the cron binary calls — `scanAndCleanGitWorktreesPaged` —
// via its injectable GitWorktreeHygieneDeps, so no 1.8k real git worktrees need to exist
// on disk. Proves: per-page scanned count stays within the configured page cap, expired
// scratchpads are skipped before paging, the full candidate set is covered without
// omission or duplication across a full cursor cycle, and 3 consecutive runs each
// complete well inside the 1200s budget from the cell's done-when.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH,
  loadMacrophageHygienePolicy,
  parseMacrophageHygienePolicy,
  scanAndCleanGitWorktreesPaged,
  type GitWorktreeHygieneDeps,
  type MacrophageHygienePolicy,
} from './hygiene.js';

const policy = loadMacrophageHygienePolicy(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH);
const SCAN_CAP = policy.wtHygiene.maxScanPerTick; // 150 per graphs/policies/macrophage-hygiene.yaml
const STALE_DAYS = policy.wtHygiene.staleDays; // 14
const SCRATCH_EXPIRY_H = policy.wtHygiene.scratchpadExpiryHours; // 48

const EXPIRED_SCRATCH_COUNT = 250;
const FRESH_SCRATCH_COUNT = 150;
const RECENT_NON_SCRATCH_COUNT = 200;
const STALE_CANDIDATE_COUNT = 1200;
const TOTAL_REGISTERED = EXPIRED_SCRATCH_COUNT + FRESH_SCRATCH_COUNT + RECENT_NON_SCRATCH_COUNT + STALE_CANDIDATE_COUNT; // 1800

interface SyntheticEntry {
  readonly path: string;
  readonly branch: string;
  readonly ageDays: number;
}

function buildRegistry(): SyntheticEntry[] {
  const rows: SyntheticEntry[] = [];
  for (let i = 0; i < EXPIRED_SCRATCH_COUNT; i += 1) {
    rows.push({ path: `/shared/session-${i}/scratchpad/wt-${i}`, branch: `feat/scratch-old-${i}`, ageDays: (SCRATCH_EXPIRY_H + 24) / 24 });
  }
  for (let i = 0; i < FRESH_SCRATCH_COUNT; i += 1) {
    rows.push({ path: `/shared/session-fresh-${i}/scratchpad/wt-${i}`, branch: `feat/scratch-fresh-${i}`, ageDays: (SCRATCH_EXPIRY_H - 24) / 24 });
  }
  for (let i = 0; i < RECENT_NON_SCRATCH_COUNT; i += 1) {
    rows.push({ path: `/shared/recent/wt-${i}`, branch: `feat/recent-${i}`, ageDays: STALE_DAYS - 1 });
  }
  for (let i = 0; i < STALE_CANDIDATE_COUNT; i += 1) {
    rows.push({ path: `/shared/stale/wt-${i}`, branch: `feat/stale-${i}`, ageDays: STALE_DAYS + 6 });
  }
  return rows;
}

function toPorcelain(rows: readonly SyntheticEntry[]): string {
  const primary = 'worktree /shared/primary\nHEAD 0000000000000000000000000000000000000000\nbranch refs/heads/main\n\n';
  const body = rows
    .map((r, idx) => `worktree ${r.path}\nHEAD ${idx.toString(16).padStart(40, '0')}\nbranch refs/heads/${r.branch}\n\n`)
    .join('');
  return primary + body;
}

// maxPrunePerTick (default 10) caps how many of a page's candidates are actually removed per
// tick — a separate, already-tested throttle (see hygiene.test.ts). To isolate and verify the
// scan/page/cursor mechanics at 1.8k scale, this policy variant raises that cap to the full
// scan page size so every scanned candidate that passes the clean/open-PR/busy guards shows up
// in `removed`, letting the coverage test confirm paging drops nothing across a full cycle.
// Overrides the parsed policy object directly (not a YAML string .replace) so a future change
// to the field's default value or formatting can't silently make this a no-op.
function loadPolicyWithUncappedPrune(): MacrophageHygienePolicy {
  const base = loadMacrophageHygienePolicy(DEFAULT_MACROPHAGE_HYGIENE_POLICY_PATH);
  return { ...base, wtHygiene: { ...base.wtHygiene, maxPrunePerTick: SCAN_CAP } };
}

function buildDeps(rows: readonly SyntheticEntry[], nowMs: number): GitWorktreeHygieneDeps {
  const ageByPath = new Map(rows.map((r) => [r.path, r.ageDays] as const));
  const porcelain = toPorcelain(rows);
  return {
    runGit: (args) => {
      if (args.includes('list') && args.includes('--porcelain')) return { status: 0, stdout: porcelain, stderr: '' };
      // status/log/remove/prune calls on individual worktrees: always clean, pushed, no-op remove.
      return { status: 0, stdout: '', stderr: '' };
    },
    pathExists: () => true,
    statMtimeMs: (p) => {
      const ageDays = ageByPath.get(p);
      return ageDays === undefined ? null : nowMs - ageDays * 24 * 60 * 60 * 1000;
    },
    readText: () => null,
    resolveOpenHeads: () => new Set<string>(),
    resolveBusyPaths: () => [],
    now: () => new Date(nowMs),
  };
}

/**
 * Stateful variant of buildDeps for the apply:true cycle: `git worktree remove <path>` actually
 * drops that row from the registry the NEXT `git worktree list --porcelain` call returns — the
 * same shrink-on-remove behavior the real cron sees — so the cursor math that accounts for
 * removedIndices is exercised against a registry that really shrinks, not a static mock.
 */
function buildStatefulApplyDeps(initialRows: readonly SyntheticEntry[], nowMs: number): {
  readonly deps: GitWorktreeHygieneDeps;
  readonly remainingPaths: () => ReadonlySet<string>;
} {
  let rows = [...initialRows];
  const ageByPath = new Map(initialRows.map((r) => [r.path, r.ageDays] as const));
  const deps: GitWorktreeHygieneDeps = {
    runGit: (args) => {
      if (args.includes('list') && args.includes('--porcelain')) return { status: 0, stdout: toPorcelain(rows), stderr: '' };
      if (args.includes('remove')) {
        const removedPath = args[args.length - 1]!;
        rows = rows.filter((r) => r.path !== removedPath);
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    pathExists: () => true,
    statMtimeMs: (p) => {
      const ageDays = ageByPath.get(p);
      return ageDays === undefined ? null : nowMs - ageDays * 24 * 60 * 60 * 1000;
    },
    readText: () => null,
    resolveOpenHeads: () => new Set<string>(),
    resolveBusyPaths: () => [],
    now: () => new Date(nowMs),
  };
  return { deps, remainingPaths: () => new Set(rows.map((r) => r.path)) };
}

describe('CRON-WT-HYGIENE-PAGE-BOUND — 1.8k-scale paging evidence', () => {
  test('3 consecutive runs: page cap respected, expired scratchpads skipped, each completes well under 1200s', () => {
    const rows = buildRegistry();
    const nowMs = Date.UTC(2026, 11, 3, 3, 0, 0);
    const deps = buildDeps(rows, nowMs);
    const dir = mkdtempSync(join(tmpdir(), 'wt-hygiene-scale-'));
    const cursorFile = join(dir, 'cursor.json');
    try {
      const timings: number[] = [];
      for (let run = 1; run <= 3; run += 1) {
        const startedAt = performance.now();
        const result = scanAndCleanGitWorktreesPaged(
          { repoPath: '/shared/primary', cursorFile, apply: false },
          deps,
        );
        const elapsedMs = performance.now() - startedAt;
        timings.push(elapsedMs);

        expect(result.totalRegistered).toBe(TOTAL_REGISTERED);
        expect(result.skippedExpiredScratchpads).toBe(EXPIRED_SCRATCH_COUNT);
        expect(result.candidateCount).toBe(STALE_CANDIDATE_COUNT);
        expect(result.scannedCount).toBeLessThanOrEqual(SCAN_CAP);
        expect(result.pageCapped).toBe(true);
        // NOTE: deps.runGit/statMtimeMs are in-memory stubs here, so this elapsedMs excludes real
        // `git status`/`git log` subprocess cost against 150 real worktrees per page. It proves the
        // paging/cursor algorithm itself has no quadratic or blocking behavior at 1.8k scale, not a
        // wall-clock guarantee under production I/O — a timed run against the real shared repo is
        // still needed before treating the done-when's literal 1200s budget as closed end-to-end.
        expect(elapsedMs).toBeLessThan(1_200_000);
      }
      // All 3 runs plus the harness itself must finish well inside the single 1200s budget.
      expect(timings.every((t) => t < 1_200_000)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('full cursor cycle covers every stale candidate exactly once — no omission, no duplication', () => {
    const rows = buildRegistry();
    const nowMs = Date.UTC(2026, 11, 3, 3, 0, 0);
    const deps = buildDeps(rows, nowMs);
    const dir = mkdtempSync(join(tmpdir(), 'wt-hygiene-scale-cycle-'));
    const cursorFile = join(dir, 'cursor.json');
    try {
      const expectedStalePaths = new Set(rows.filter((r) => !r.path.includes('/scratchpad/') && r.ageDays >= STALE_DAYS).map((r) => r.path));
      expect(expectedStalePaths.size).toBe(STALE_CANDIDATE_COUNT);

      const uncappedPrunePolicy = loadPolicyWithUncappedPrune();
      const seen: string[] = [];
      const pageCount = Math.ceil(STALE_CANDIDATE_COUNT / SCAN_CAP);
      for (let page = 0; page < pageCount; page += 1) {
        const result = scanAndCleanGitWorktreesPaged(
          { repoPath: '/shared/primary', policy: uncappedPrunePolicy, cursorFile, apply: false },
          deps,
        );
        expect(result.scannedCount).toBeLessThanOrEqual(SCAN_CAP);
        seen.push(...result.removed); // apply:false -> removed lists every page entry that passed all guards.
      }
      expect(seen.length).toBe(STALE_CANDIDATE_COUNT);
      expect(new Set(seen).size).toBe(STALE_CANDIDATE_COUNT); // no duplicates across the cycle
      expect(new Set(seen)).toEqual(expectedStalePaths); // no omissions across the cycle
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('apply:true full cursor cycle actually removes every stale candidate exactly once — no omission, no duplication', () => {
    // The real cron calls this with --apply, where each removal shrinks the NEXT `git worktree
    // list` read. The dry-run cycle test above uses a static registry; this one uses a stateful
    // registry so the cursor math that accounts for removedIndices is exercised against a
    // registry that really shrinks, matching production rather than just the dry-run read path.
    const rows = buildRegistry();
    const nowMs = Date.UTC(2026, 11, 3, 3, 0, 0);
    const { deps, remainingPaths } = buildStatefulApplyDeps(rows, nowMs);
    const dir = mkdtempSync(join(tmpdir(), 'wt-hygiene-scale-apply-cycle-'));
    const cursorFile = join(dir, 'cursor.json');
    try {
      const expectedStalePaths = new Set(rows.filter((r) => !r.path.includes('/scratchpad/') && r.ageDays >= STALE_DAYS).map((r) => r.path));
      expect(expectedStalePaths.size).toBe(STALE_CANDIDATE_COUNT);

      const uncappedPrunePolicy = loadPolicyWithUncappedPrune();
      const seen: string[] = [];
      // Generous safety margin over the dry-run page count: a shrinking registry must not need
      // *more* passes than a static one to cover the same candidate set.
      const maxIterations = Math.ceil(STALE_CANDIDATE_COUNT / SCAN_CAP) + 2;
      for (let i = 0; i < maxIterations && seen.length < STALE_CANDIDATE_COUNT; i += 1) {
        const result = scanAndCleanGitWorktreesPaged(
          { repoPath: '/shared/primary', policy: uncappedPrunePolicy, cursorFile, apply: true },
          deps,
        );
        expect(result.scannedCount).toBeLessThanOrEqual(SCAN_CAP);
        seen.push(...result.removed);
      }
      expect(seen.length).toBe(STALE_CANDIDATE_COUNT);
      expect(new Set(seen).size).toBe(STALE_CANDIDATE_COUNT); // no duplicates across the cycle
      expect(new Set(seen)).toEqual(expectedStalePaths); // no omissions across the cycle
      // Every stale candidate was actually removed from the live registry, not just reported.
      const remaining = remainingPaths();
      for (const path of expectedStalePaths) expect(remaining.has(path)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
