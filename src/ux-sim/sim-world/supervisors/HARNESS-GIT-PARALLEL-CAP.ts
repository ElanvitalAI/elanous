import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { getGitLimiterStats, resetGitLimiterForTest, withGitLimiterPatrolStatePath } from '../../../harness/git-limiter.js';
import { patrolStatePath } from '../../../res-policy/patrol-run.js';
import { setShellApprover } from '../../../shell-primitive/index.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import { resetShellRunnerDeps, setShellRunnerDeps } from '../../../shell-runner/dispatch.js';
import type { ShellHandle } from '../../../shell-runner/types.js';
import { dispatchRunShell } from '../../../skills/tools/shell.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

interface PolicyShape {
  default_concurrency?: number;
  pressure_concurrency?: number;
}

function readPolicyFromRepo(): { ok: true; defaultCap: number; pressureCap: number } | { ok: false; reason: string } {
  const policyPath = join(import.meta.dir, '../../../../graphs/policies/harness-git-parallel.yaml');
  if (!existsSync(policyPath)) return { ok: false, reason: 'policy-file-missing' };
  const parsed = parse(readFileSync(policyPath, 'utf8')) as PolicyShape | null;
  const defaultCap = parsed?.default_concurrency;
  const pressureCap = parsed?.pressure_concurrency;
  if (typeof defaultCap !== 'number' || !Number.isFinite(defaultCap) || defaultCap < 1) {
    return { ok: false, reason: 'invalid-default-concurrency' };
  }
  if (typeof pressureCap !== 'number' || !Number.isFinite(pressureCap) || pressureCap < 1) {
    return { ok: false, reason: 'invalid-pressure-concurrency' };
  }
  return { ok: true, defaultCap, pressureCap };
}

async function runBatchGreps(repoDir: string, count: number): Promise<{ maxInFlight: number; allOk: boolean; firstFailure?: unknown }> {
  resetGitLimiterForTest();
  let spawned = 0;
  const results = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      dispatchRunShell(
        { command: ['git', 'grep', '-n', `token_${i}_marker`, '--', 'file.txt'], cwd: repoDir },
        { onSpawn: () => { spawned++; } },
      ),
    ),
  );
  const maxInFlight = getGitLimiterStats().maxObservedActive;
  const badIdx = results.findIndex((r, i) => r.exitCode !== 0 || !r.stdout.includes(`token_${i}_marker`));
  const allOk = results.length === count && spawned === count && badIdx === -1;
  return {
    maxInFlight,
    allOk,
    ...(badIdx >= 0 ? { firstFailure: { idx: badIdx, exitCode: results[badIdx]?.exitCode, outcome: results[badIdx]?.outcome, output: results[badIdx]?.output, stderr: results[badIdx]?.stderr } } : {}),
  };
}

async function runBgBatchGreps(repoDir: string, count: number): Promise<{ maxInFlight: number; allStarted: boolean; allOk: boolean; firstFailure?: unknown }> {
  let inFlight = 0;
  let maxInFlight = 0;
  const handles: ShellHandle[] = [];
  const results = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      dispatchRunShell(
        { command: ['git', 'grep', '-n', `token_${i}_marker`, '--', 'file.txt'], cwd: repoDir, mode: 'bg' },
        {
          onHandle: (handle) => {
            handles.push(handle);
            inFlight++;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            void handle.result.then(() => { inFlight--; }, () => { inFlight--; });
          },
        },
      ),
    ),
  );
  const settled = await Promise.all(handles.map((h) => h.result));
  const allStarted = results.length === count && results.every((r) => r.outcome === 'started');
  const badIdx = settled.findIndex((r, i) => r.exitCode !== 0 || !r.stdout.text.includes(`token_${i}_marker`));
  const allOk = settled.length === count && badIdx === -1;
  return {
    maxInFlight,
    allStarted,
    allOk,
    ...(badIdx >= 0 ? { firstFailure: { idx: badIdx, exitCode: settled[badIdx]?.exitCode, outcome: settled[badIdx]?.outcome } } : {}),
  };
}

async function runUnapprovedFetchDoesNotBlockGrep(repoDir: string, pendingCount: number): Promise<{ ok: boolean; reason?: string; grepOutcome?: string }> {
  const pendingResolvers: Array<() => void> = [];
  let approvalEntered = 0;
  let allEnteredResolve!: () => void;
  const allEntered = new Promise<void>((resolve) => { allEnteredResolve = resolve; });

  setShellApprover((req) => {
    if (req.command[1] === 'fetch') {
      approvalEntered++;
      if (approvalEntered === pendingCount) allEnteredResolve();
      return new Promise<'deny-once'>((resolve) => {
        pendingResolvers.push(() => resolve('deny-once'));
      });
    }
    return Promise.resolve('allow-once');
  });

  try {
    const fetchPromises = Array.from({ length: pendingCount }, (_, i) =>
      dispatchRunShell({ command: ['git', 'fetch', `origin_${i}`], cwd: repoDir, approval: 'always' }),
    );
    await allEntered;

    const grepPromise = dispatchRunShell({ command: ['git', 'grep', '-n', 'token_0_marker', '--', 'file.txt'], cwd: repoDir });
    const race = await Promise.race([
      grepPromise.then((res) => ({ kind: 'grep' as const, res })),
      new Promise<{ kind: 'timeout' }>((resolve) => setTimeout(() => resolve({ kind: 'timeout' }), 1500)),
    ]);

    for (const resolvePending of pendingResolvers) resolvePending();
    await Promise.all(fetchPromises);

    if (race.kind === 'timeout') {
      return { ok: false, reason: 'grep-blocked-by-unapproved-fetch' };
    }
    if (race.res.exitCode !== 0 || !race.res.stdout.includes('token_0_marker')) {
      return { ok: false, reason: 'grep-failed-while-fetch-pending', grepOutcome: race.res.outcome };
    }
    return { ok: true, grepOutcome: race.res.outcome };
  } finally {
    setShellApprover(null);
  }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });

  const repoDir = join(ctx.universeRoot, 'repo');
  mkdirSync(repoDir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', timeout: 10_000 }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Simulation');
  git('config', 'user.email', 'simulation@example.invalid');
  const lines = Array.from({ length: 54 }, (_, i) => `line ${i} token_${i}_marker`).join('\n') + '\n';
  writeFileSync(join(repoDir, 'file.txt'), lines);
  git('add', 'file.txt');
  git('commit', '-m', 'seed tokens');

  const stateFile = patrolStatePath(ctx.universeRoot);
  return withGitLimiterPatrolStatePath(stateFile, async () => {
    // 1. Run 54 parallel git greps through the real RunShell entry point.
    const normalBatch = await runBatchGreps(repoDir, 54);
    if (!normalBatch.allOk) return fail('normal-batch-failed', normalBatch);

    const policy = readPolicyFromRepo();
    if (!policy.ok) return fail(policy.reason, { normalBatch });

    if (normalBatch.maxInFlight < 1 || normalBatch.maxInFlight > policy.defaultCap) {
      return fail('normal-cap-exceeded', { maxInFlight: normalBatch.maxInFlight, defaultCap: policy.defaultCap });
    }

    // 2. Run 18 parallel mode='bg' git greps through the runner path and verify slots stay held until handle.result settles.
    setShellRunnerDeps({ registry: createShellRegistry() });
    let bgBatch: Awaited<ReturnType<typeof runBgBatchGreps>>;
    try {
      bgBatch = await runBgBatchGreps(repoDir, 18);
    } finally {
      resetShellRunnerDeps();
    }
    if (!bgBatch.allStarted || !bgBatch.allOk) return fail('bg-batch-failed', bgBatch);
    if (bgBatch.maxInFlight < 1 || bgBatch.maxInFlight > policy.defaultCap) {
      return fail('bg-cap-exceeded', { maxInFlight: bgBatch.maxInFlight, defaultCap: policy.defaultCap });
    }

    // 3. Unapproved legacy git fetch requests must not hold limiter slots and block unrelated git grep.
    const approvalIsolation = await runUnapprovedFetchDoesNotBlockGrep(repoDir, policy.defaultCap);
    if (!approvalIsolation.ok) return fail(approvalIsolation.reason ?? 'approval-isolation-failed', approvalIsolation);

    // 4. Simulate guardian memory pressure in the isolated universe root.
    mkdirSync(dirname(stateFile), { recursive: true });
    const nowIso = new Date().toISOString();
    writeFileSync(stateFile, JSON.stringify({
      active: { 'memory-low:sim-host': nowIso },
      idleSince: {},
      lastTick: {
        at: nowIso,
        mode: 'live',
        findings: [{ key: 'memory-low:sim-host', rule: 'memory-low', subject: 'sim-host', severity: 'critical', detail: 'free 5% < 10%' }],
        vm: [],
      },
    }));

    const pressureBatch = await runBatchGreps(repoDir, 12);
    if (!pressureBatch.allOk) return fail('pressure-batch-failed', pressureBatch);
    if (pressureBatch.maxInFlight !== policy.pressureCap) {
      return fail('pressure-cap-not-enforced', { maxInFlight: pressureBatch.maxInFlight, pressureCap: policy.pressureCap });
    }

    ctx.recorder.event('harness-git-parallel-cap', {
      normalMaxInFlight: normalBatch.maxInFlight,
      bgMaxInFlight: bgBatch.maxInFlight,
      defaultCap: policy.defaultCap,
      pressureMaxInFlight: pressureBatch.maxInFlight,
      pressureCap: policy.pressureCap,
      approvalIsolationOk: approvalIsolation.ok,
    });

    return { ok: true };
  });
}

export const simWorldScenarios: SimWorldScenario[] = [
  { id: 'HARNESS-GIT-PARALLEL-CAP', title: 'Harness parallel git children obey host policy cap and drop to 1 under memory pressure', run },
];
