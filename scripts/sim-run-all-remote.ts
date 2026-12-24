// Remote-only sim world dispatcher. Invoke with `bun scripts/sim-run-all-remote.ts`.
// Remote results are observations, not a claim that a regression is genuine without a main comparison.
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offloadRun, loadOffloadPolicy } from '../src/kit/heavy-offload/live.js';
import { loadSimWorldPack } from '../src/ux-sim/sim-world/pack-loader.js';
import { discoverSimWorldIds, DEFAULT_SIM_WORLD_PACK_ROOT } from '../src/ux-sim/sim-world/world-registry.js';
import { runSimWorlds } from '../src/ux-sim/sim-world/kernel.js';
import type { SimWorldSummary } from '../src/ux-sim/sim-world/types.js';

export interface RemoteJob { world: string; only: string | null; revision?: 'main' }
export interface RemoteResult { rc: number; where: string; stdout: string; why?: string }
export type Dispatch = (job: RemoteJob) => RemoteResult;

// A scene per job prevents any large pack from hitting the pack's wall cap due to its size.
// Each job still has exactly one world. Empty worlds get a whole-world job.
export function planJobs(packRoot = DEFAULT_SIM_WORLD_PACK_ROOT): RemoteJob[] {
  return discoverSimWorldIds(packRoot).flatMap((world): RemoteJob[] => {
    const scenes = loadSimWorldPack(world, packRoot).scenarios;
    return scenes.length ? scenes.map((scene) => ({ world, only: scene.id })) : [{ world, only: null }];
  });
}

export function dispatchRemote(job: RemoteJob): RemoteResult {
  const chunks: Uint8Array[] = [];
  const policy = loadOffloadPolicy();
  // The remote-only door must never use even a policy-enabled local fallback.
  const result = offloadRun({ cmd: ['bun', 'scripts/sim-run-all-remote.ts', 'worker', job.world, job.only ?? '-', job.revision ?? 'head'],
    forceRemote: true, allowLocal: false, policy: { ...policy, localFallbackBelowLoad1: 0 },
    out: (bytes) => { chunks.push(Uint8Array.from(bytes)); }, err: () => {} });
  return { ...result, stdout: Buffer.concat(chunks).toString('utf8') };
}

export interface RemoteObservation { job: RemoteJob; status: 'measured' | 'infra'; summary: SimWorldSummary | null; reason?: string }
export type Classification = 'true regression' | 'same on main' | 'stale scene' | 'infra' | 'unmeasured';
export interface ClassifiedRow { world: string; scenario: string; engine: string; classification: Classification; head: string; main: string | null; reason: string }

/** Rank measured genuine regressions by affected engine rows; ties use world and scene names. */
export function rankRegressions(rows: readonly ClassifiedRow[]): { world: string; scenario: string; affected: number }[] {
  const scenes = new Map<string, { world: string; scenario: string; engines: Set<string> }>();
  for (const row of rows) {
    if (row.classification !== 'true regression') continue;
    const key = JSON.stringify([row.world, row.scenario]);
    const entry = scenes.get(key) ?? { world: row.world, scenario: row.scenario, engines: new Set<string>() };
    entry.engines.add(row.engine);
    scenes.set(key, entry);
  }
  return [...scenes.values()].map(({ world, scenario, engines }) => ({ world, scenario, affected: engines.size }))
    .sort((a, b) => b.affected - a.affected || a.world.localeCompare(b.world) || a.scenario.localeCompare(b.scenario))
    .slice(0, 10);
}

/** Classify failing head rows only. Missing, ambiguous or unmeasured baselines are never called regressions. */
export function classifyObservations(head: readonly RemoteObservation[], main: readonly RemoteObservation[]): ClassifiedRow[] {
  const out: ClassifiedRow[] = [];
  const base = new Map<string, RemoteObservation[]>();
  for (const item of main) {
    const key = JSON.stringify([item.job.world, item.job.only]);
    base.set(key, [...(base.get(key) ?? []), item]);
  }
  for (const item of head) {
    if (item.status !== 'measured' || !item.summary) {
      out.push({ world: item.job.world, scenario: item.job.only ?? '*', engine: '*', classification: 'infra', head: 'infra', main: null, reason: item.reason ?? 'head job failed' });
      continue;
    }
    const peers = base.get(JSON.stringify([item.job.world, item.job.only])) ?? [];
    for (const row of item.summary.scenarios) {
      if (['pass', 'xfail', 'promoted'].includes(row.verdict)) continue;
      const matches = peers.length === 1 && peers[0]?.status === 'measured'
        ? peers[0].summary?.scenarios.filter((candidate) => candidate.world === row.world && candidate.scenario === row.scenario && candidate.engine === row.engine && candidate.seed === row.seed) ?? [] : [];
      const previous = matches.length === 1 ? matches[0]! : null;
      let classification: Classification = 'unmeasured';
      let reason = 'baseline missing, ambiguous or unmeasured';
      if (row.verdict === 'infra-error' || row.actual === 'infra-error') {
        classification = 'infra'; reason = 'head infrastructure failure';
      } else if (previous && (previous.verdict === 'infra-error' || previous.actual === 'infra-error')) {
        classification = 'infra'; reason = 'baseline infrastructure failure';
      } else if (previous && ['pass', 'fail'].includes(previous.actual) && ['unlisted', 'wrong-reason-red', 'promote-required'].includes(row.verdict)) {
        classification = 'stale scene'; reason = 'head expectation requires review';
      } else if (previous && row.actual === 'fail' && previous.actual === 'fail' &&
          typeof row.diffFirstLine === 'string' && row.diffFirstLine.length > 0 && row.diffFirstLine === previous.diffFirstLine) {
        classification = 'same on main'; reason = 'same failure on both revisions';
      } else if (previous && row.actual === 'fail' && previous.actual === 'pass') {
        classification = 'true regression'; reason = 'scenario passes on main and fails on head';
      }
      out.push({ world: row.world, scenario: row.scenario, engine: row.engine, classification, head: row.verdict,
        main: previous?.verdict ?? null, reason });
    }
  }
  return out;
}
export function runRemoteJobs(jobs: readonly RemoteJob[], dispatch: Dispatch = dispatchRemote): RemoteObservation[] {
  return jobs.map((job) => {
    try {
      const result = dispatch(job);
      if (result.where !== 'remote' || (result.rc !== 0 && result.rc !== 1))
        return { job, status: 'infra', summary: null, reason: result.why ?? `offload ${result.where} rc ${result.rc}` };
      const summary: unknown = JSON.parse(result.stdout);
      if (!summary || typeof summary !== 'object' || (summary as SimWorldSummary).schema !== 'sim-world.summary/1' ||
          !Array.isArray((summary as SimWorldSummary).scenarios) ||
          JSON.stringify((summary as SimWorldSummary).worlds) !== JSON.stringify([job.world]) ||
          (summary as SimWorldSummary).only !== job.only ||
          (summary as SimWorldSummary).engine !== 'both' || (summary as SimWorldSummary).seed !== 1 ||
          (job.only !== null && ((summary as SimWorldSummary).scenarios.length !== 2 ||
            new Set((summary as SimWorldSummary).scenarios.map((row) => row.engine)).size !== 2)) ||
          (summary as SimWorldSummary).scenarios.some((row) => row.world !== job.world || (job.only !== null && row.scenario !== job.only) ||
            !['legacy', 'graph'].includes(row.engine) || typeof row.verdict !== 'string'))
        throw new Error('invalid remote summary');
      return { job, status: 'measured', summary: summary as SimWorldSummary };
    } catch (error) {
      return { job, status: 'infra', summary: null, reason: error instanceof Error ? error.message : String(error) };
    }
  });
}

async function worker(world: string, only: string | null, revision: string): Promise<void> {
  if (revision !== 'head' && revision !== 'main') throw new Error('invalid revision');
  const root = mkdtempSync(join(tmpdir(), 'sim-run-all-worker-'));
  let checkout: string | null = null;
  try {
    if (revision === 'main') {
      // The baseline uses main's own kernel, packs and scenes, not head's code with old expectations.
      const sha = spawnSync('git', ['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'], { encoding: 'utf8' });
      if (sha.status !== 0 || !/^[0-9a-f]{40}$/u.test(sha.stdout.trim())) throw new Error('main ref unavailable');
      checkout = join(root, 'main');
      const added = spawnSync('git', ['worktree', 'add', '--detach', checkout, sha.stdout.trim()], { encoding: 'utf8' });
      if (added.status !== 0) throw new Error(`main worktree failed: ${added.stderr.trim()}`);
      const dependencies = join(process.cwd(), 'node_modules');
      if (existsSync(dependencies)) symlinkSync(dependencies, join(checkout, 'node_modules'), 'dir');
      const mainKernel = await import(join(checkout, 'src/ux-sim/sim-world/kernel.ts')) as typeof import('../src/ux-sim/sim-world/kernel.js');
      const summary = await mainKernel.runSimWorlds({ worldId: world, seed: 1, engine: 'both', only, stateRoot: root,
        runId: 'remote-main', expectBaseFile: null });
      if (summary.sourceHead !== sha.stdout.trim()) throw new Error('main worktree revision mismatch');
      process.stdout.write(JSON.stringify(summary));
      if (!summary.ok) process.exitCode = 1;
      return;
    }
    if (!discoverSimWorldIds().includes(world)) throw new Error(`unknown world: ${world}`);
    const summary = await runSimWorlds({ worldId: world, seed: 1, engine: 'both', only, stateRoot: root,
      runId: 'remote', expectBaseFile: null });
    process.stdout.write(JSON.stringify(summary));
    if (!summary.ok) process.exitCode = 1;
  } finally {
    if (checkout) spawnSync('git', ['worktree', 'remove', '--force', checkout]);
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv[2] === 'worker' && process.argv.length === 6) {
    await worker(process.argv[3]!, process.argv[4] === '-' ? null : process.argv[4]!, process.argv[5]!);
  } else if (process.argv.length === 2) {
    const observations = runRemoteJobs(planJobs());
    const compareJobs = observations.filter((row) => row.status === 'measured' && row.job.only !== null &&
      row.summary?.scenarios.some((scene) => !['pass', 'xfail', 'promoted', 'infra-error'].includes(scene.verdict)))
      .map((row): RemoteJob => ({ ...row.job, revision: 'main' }));
    const baseline = runRemoteJobs(compareJobs);
    const table = classifyObservations(observations, baseline);
    process.stdout.write(`${JSON.stringify({ schema: 'sim-run-all.remote/1', observations, baseline, table, top10: rankRegressions(table) }, null, 2)}\n`);
    if (table.length) process.exitCode = 1;
  } else {
    process.stderr.write('usage: bun scripts/sim-run-all-remote.ts\n');
    process.exitCode = 2;
  }
}
