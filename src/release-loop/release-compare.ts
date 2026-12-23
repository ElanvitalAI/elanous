import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareFailures, type FailureCompare, type TestRun } from '../kit/gate-desk/failure-compare.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../util/spawn-sync-output.js';

const TEST_FILE_PATTERN = /\.test\.(?:tsx?|jsx?|mts|cts)$/;
const CUSTOMER_APP_PREFIXES = ['apps/desktop/', 'apps/pwa/', 'apps/'] as const;

export interface BatchExecutionResult {
  /** Whether the batch ran to completion (false when killed, timed out, or cut mid-run). */
  ended: boolean;
  /** Files within this batch that actually completed and produced a result. If omitted and `ended` is true, all batch files are measured; if omitted and `ended` is false, none are measured. */
  completedFiles?: readonly string[];
  /** Head test run output (for failure comparison). */
  head?: TestRun;
  /** Base test run output (for failure comparison against previous release). */
  base?: TestRun | null;
  /** Optional reason when interrupted or errored. */
  reason?: string;
}

export interface ReleaseCompareOptions {
  repoRoot: string;
  /** Optional caller-supplied inventory to validate against the repository's full test inventory. */
  inventory?: readonly string[];
  /** Maximum test files per batch (default 100). */
  batchSize?: number;
  /** Custom git runner (returns stdout). Defaults to `git -C <repoRoot> ...`. */
  runGit?: (args: readonly string[], cwd: string) => string;
  /** Custom batch runner. Defaults to running `bun run test:deterministic` in `repoRoot`. */
  runBatch?: (files: readonly string[], batchIndex: number) => Promise<BatchExecutionResult> | BatchExecutionResult;
}

export interface ReleaseCompareResult {
  ok: boolean;
  outcome: 'pass' | 'fail' | 'unmeasured';
  totalFiles: number;
  measuredCount: number;
  unmeasuredCount: number;
  measuredFiles: string[];
  unmeasuredFiles: string[];
  executionOrder: string[];
  missingAppTests: string[];
  freshFailures: string[];
  preexistingFailures: string[];
  unknownFailures: string[];
  reason: string;
}

function normalizeRepoPath(file: string): string {
  return file.replace(/\\/g, '/').replace(/^\.\//, '').trim();
}

function defaultRunGit(args: readonly string[], cwd: string): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8', maxBuffer: SPAWN_SYNC_MAX_BUFFER });
}

/** Discover every tracked test file in the repository, including `apps/desktop` and `apps/pwa`. */
export function discoverRepoTestFiles(
  repoRoot: string,
  runGit: (args: readonly string[], cwd: string) => string = defaultRunGit,
): string[] {
  const raw = runGit(['ls-files', '-z', '--', '*.test.*'], repoRoot);
  const files = raw
    .split('\0')
    .map(normalizeRepoPath)
    .filter((file) => file.length > 0 && TEST_FILE_PATTERN.test(file));
  return [...new Set(files)].sort();
}

/** True when a test path belongs to a customer-facing app under `apps/`. */
export function isCustomerAppTest(file: string): boolean {
  const normalized = normalizeRepoPath(file);
  return normalized.startsWith('apps/');
}

function customerAppRank(file: string): number {
  const normalized = normalizeRepoPath(file);
  for (let i = 0; i < CUSTOMER_APP_PREFIXES.length; i++) {
    if (normalized.startsWith(CUSTOMER_APP_PREFIXES[i]!)) return i;
  }
  return CUSTOMER_APP_PREFIXES.length;
}

/** Order customer-app tests (`apps/desktop/`, `apps/pwa/`, other `apps/`) before all other repository tests. */
export function orderCustomerAppsFirst(files: readonly string[]): string[] {
  const unique = [...new Set(files.map(normalizeRepoPath).filter(Boolean))];
  return unique.sort((a, b) => {
    const rankDiff = customerAppRank(a) - customerAppRank(b);
    return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
  });
}

/** Verify that every test file under `apps/` in the repository is present in the comparison inventory. */
export function validateCustomerAppInventory(
  repoFiles: readonly string[],
  inventoryFiles: readonly string[],
): { ok: boolean; missingAppTests: string[]; reason: string } {
  const inventorySet = new Set(inventoryFiles.map(normalizeRepoPath).filter(Boolean));
  const missingAppTests = repoFiles
    .map(normalizeRepoPath)
    .filter((file) => isCustomerAppTest(file) && !inventorySet.has(file))
    .sort();
  if (missingAppTests.length > 0) {
    return {
      ok: false,
      missingAppTests,
      reason: `missing ${missingAppTests.length} customer-app test(s) from comparison inventory: ${missingAppTests.slice(0, 5).join(', ')}`,
    };
  }
  return { ok: true, missingAppTests: [], reason: 'all customer-app tests present in inventory' };
}

function defaultRunBatch(repoRoot: string): (files: readonly string[]) => BatchExecutionResult {
  return (files) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-compare-'));
    const junitPath = join(dir, 'junit.xml');
    try {
      const res = spawnSync(
        'bun',
        ['run', 'test:deterministic', '--reporter=junit', `--reporter-outfile=${junitPath}`, ...files],
        { cwd: repoRoot, encoding: 'utf8', maxBuffer: SPAWN_SYNC_MAX_BUFFER },
      );
      const log = `${res.stdout ?? ''}${res.stderr ?? ''}`;
      const junit = existsSync(junitPath) ? readFileSync(junitPath, 'utf8') : null;
      const ended = res.status !== null && !res.error && junit !== null && junit.trimEnd().endsWith('</testsuites>');
      return {
        ended,
        head: { log, junit, files },
        ...(ended ? {} : { reason: res.error ? String(res.error) : `batch exited with status=${String(res.status)}` }),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

/** Run the pre-release comparison across all repository test files, customer apps first. */
export async function runPreReleaseCompare(options: ReleaseCompareOptions): Promise<ReleaseCompareResult> {
  const runGit = options.runGit ?? defaultRunGit;
  const runBatch = options.runBatch ?? defaultRunBatch(options.repoRoot);
  const batchSize = options.batchSize ?? 100;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new Error(`invalid batchSize: ${String(options.batchSize)}`);
  }

  let repoFiles: string[];
  try {
    repoFiles = discoverRepoTestFiles(options.repoRoot, runGit);
  } catch (error) {
    return {
      ok: false,
      outcome: 'fail',
      totalFiles: 0,
      measuredCount: 0,
      unmeasuredCount: 0,
      measuredFiles: [],
      unmeasuredFiles: [],
      executionOrder: [],
      missingAppTests: [],
      freshFailures: [],
      preexistingFailures: [],
      unknownFailures: [],
      reason: `test discovery failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (repoFiles.length === 0) {
    return {
      ok: false,
      outcome: 'fail',
      totalFiles: 0,
      measuredCount: 0,
      unmeasuredCount: 0,
      measuredFiles: [],
      unmeasuredFiles: [],
      executionOrder: [],
      missingAppTests: [],
      freshFailures: [],
      preexistingFailures: [],
      unknownFailures: [],
      reason: 'no test files discovered in repository',
    };
  }

  const repoSet = new Set(repoFiles);
  const candidateFiles = options.inventory
    ? orderCustomerAppsFirst(options.inventory)
    : orderCustomerAppsFirst(repoFiles);

  const appCheck = validateCustomerAppInventory(repoFiles, candidateFiles);
  if (!appCheck.ok) {
    return {
      ok: false,
      outcome: 'fail',
      totalFiles: repoFiles.length,
      measuredCount: 0,
      unmeasuredCount: repoFiles.length,
      measuredFiles: [],
      unmeasuredFiles: [...repoFiles],
      executionOrder: [],
      missingAppTests: appCheck.missingAppTests,
      freshFailures: [],
      preexistingFailures: [],
      unknownFailures: [],
      reason: appCheck.reason,
    };
  }

  // Only repository-tracked files count toward the repository's total test-file count.
  const executionOrder = candidateFiles.filter((file) => repoSet.has(file));
  const missingRepoFiles = repoFiles.filter((file) => !executionOrder.includes(file));
  const measuredSet = new Set<string>();
  const unmeasuredSet = new Set<string>(missingRepoFiles);
  const freshFailures: string[] = [];
  const preexistingFailures: string[] = [];
  const unknownFailures: string[] = [];
  const interruptionReasons: string[] = [];

  for (let i = 0, batchIndex = 0; i < executionOrder.length; i += batchSize, batchIndex++) {
    const batch = executionOrder.slice(i, i + batchSize);
    let result: BatchExecutionResult;
    try {
      result = await runBatch(batch, batchIndex);
    } catch (error) {
      result = { ended: false, completedFiles: [], reason: error instanceof Error ? error.message : String(error) };
    }

    const completedInBatch = result.ended
      ? (result.completedFiles ? result.completedFiles.map(normalizeRepoPath).filter((f) => batch.includes(f)) : batch)
      : (result.completedFiles ? result.completedFiles.map(normalizeRepoPath).filter((f) => batch.includes(f)) : []);

    const completedSet = new Set(completedInBatch);
    for (const file of batch) {
      if (completedSet.has(file)) measuredSet.add(file);
      else unmeasuredSet.add(file);
    }

    if (!result.ended) {
      interruptionReasons.push(result.reason ?? `batch ${batchIndex} interrupted`);
    }

    if (result.head) {
      const cmp: FailureCompare = compareFailures(result.head, result.base ?? null);
      freshFailures.push(...cmp.fresh);
      preexistingFailures.push(...cmp.preexisting);
      unknownFailures.push(...cmp.unknown);
    }
  }

  // Ensure disjoint partition summing to repoFiles.length.
  for (const file of measuredSet) unmeasuredSet.delete(file);
  for (const file of repoFiles) {
    if (!measuredSet.has(file) && !unmeasuredSet.has(file)) unmeasuredSet.add(file);
  }

  const measuredFiles = repoFiles.filter((file) => measuredSet.has(file));
  const unmeasuredFiles = repoFiles.filter((file) => unmeasuredSet.has(file));
  const totalFiles = repoFiles.length;
  const measuredCount = measuredFiles.length;
  const unmeasuredCount = unmeasuredFiles.length;

  const dedupFresh = [...new Set(freshFailures)].sort();
  const dedupPreexisting = [...new Set(preexistingFailures)].sort();
  const dedupUnknown = [...new Set(unknownFailures)].sort();

  const outcome: ReleaseCompareResult['outcome'] =
    dedupFresh.length > 0 ? 'fail' : unmeasuredCount > 0 || dedupUnknown.length > 0 ? 'unmeasured' : 'pass';
  const ok = outcome === 'pass';

  const reason =
    outcome === 'pass'
      ? `measured ${measuredCount}/${totalFiles} test files (customer apps first); 0 fresh failures`
      : outcome === 'fail'
        ? `${dedupFresh.length} fresh failure(s); measured ${measuredCount}/${totalFiles}, unmeasured ${unmeasuredCount}`
        : `unmeasured ${unmeasuredCount}/${totalFiles} test file(s)${interruptionReasons.length ? `: ${interruptionReasons[0]}` : ''}`;

  return {
    ok,
    outcome,
    totalFiles,
    measuredCount,
    unmeasuredCount,
    measuredFiles,
    unmeasuredFiles,
    executionOrder,
    missingAppTests: [],
    freshFailures: dedupFresh,
    preexistingFailures: dedupPreexisting,
    unknownFailures: dedupUnknown,
    reason,
  };
}

export function formatReleaseCompareSummary(result: ReleaseCompareResult): string {
  return `release-compare: ${result.outcome} · measured=${result.measuredCount} · unmeasured=${result.unmeasuredCount} · total=${result.totalFiles} · ${result.reason}`;
}
