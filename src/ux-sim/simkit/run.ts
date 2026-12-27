// SimKit run — `eln sim run <pack> [--seeds 1..5] [--world <id>] [--pr <n>] [--cell <id>]` (내부 문서 `SIMKIT` §2).
//
// S: agents verified a change with a real run (child harness · pregate · TA) — 10–40 minutes and a host each.
// C: the sim-world kernel already ran scenes deterministically in a network-zero sandbox, but one world × one seed per call,
//    with the judge's receipt naming rule ({pr}-{head12}-s{seed}-{scene}) to be typed by hand, and no isolation between two
//    sims on one host.
// A: one call = pack ref → isolation → seeds × scenes through the SAME kernel (runSimWorlds · no second framework) → verify →
//    simkit-receipt@1. The pipeline is the graph graphs/sim/simkit-run.yaml (code nodes setup/run/release · verify node);
//    this file only registers its handlers. With --pr every scene run is named the way the judge binds it and published.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../instance/test-write-guard.js';
import { isAbsolute, join, resolve } from 'node:path';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { runGraph } from '../../graph-runner/runner.js';
import { publishSimReceipt } from '../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds, SIM_WORLD_PACK_ROOT } from '../sim-world/kernel.js';
import { sandboxedRunnerCommand } from '../world.js';
import type { SimWorldEngineOption } from '../sim-world/types.js';
import { allocateSimIsolation, type SimIsolation, type SimIsolationDeps } from './isolation.js';
import { resolveSimKitPackRef, type SimKitPackRef } from './pack-ref.js';
import { loadSimKitPolicy, type SimKitPolicy } from './policy.js';
import { buildSimKitReceipt, rowFromSummary, type SimKitReceipt, type SimKitRunRow } from './receipt.js';

export const SIMKIT_RUN_GRAPH = resolve(import.meta.dir, '../../../graphs/sim/simkit-run.yaml');
const REPO_ROOT = resolve(import.meta.dir, '../../..');

export interface SimKitRunOptions {
  readonly ref: string;
  readonly world?: string;
  /** Run only these scenes of the resolved pack (`--touched`); a name not in the pack is a setup failure. */
  readonly onlyScenes?: readonly string[];
  /** Seeds to run. Default 1..policy.run.defaultSeeds (= judging.sim_evidence.min_seeds). */
  readonly seeds?: readonly number[];
  readonly engine?: SimWorldEngineOption;
  readonly pr?: number;
  readonly cell?: string;
  /** Where isolation dirs live (default <tmpdir>/<isolation.state_dir>). */
  readonly parent?: string;
  /** Scene runs in flight at once (default policy run.parallel). */
  readonly parallel?: number;
  readonly packRoot?: string;
  readonly policy?: SimKitPolicy;
  readonly isolationDeps?: SimIsolationDeps;
  /** 'inline' runs scenes in this process (unit tests). Default: the OS network-zero sandbox when this host has one (unshare -rn ·
   *  bwrap · sandbox-exec), else inline with a loud `sandbox-unavailable` event in the receipt — an agent inside a capsule (where a
   *  nested sandbox is refused) still gets a verdict, and the receipt says it ran without the OS network wall. */
  readonly isolate?: 'sandbox' | 'inline';
  /** Test seam: can this host run the OS sandbox? Default probes sandboxedRunnerCommand. */
  readonly sandboxAvailable?: (root: string) => string | null;
  /** Test seam / A-B side: the checkout whose HEAD is the receipt's sourceHead. */
  readonly sourceHead?: string | null;
  readonly publish?: (summaryPath: string, runId: string) => string | null;
  readonly onRow?: (row: SimKitRunRow) => void;
  /** A/B side: the kernel of the checkout under test (its own scene modules) instead of this checkout's. */
  readonly runWorlds?: typeof runSimWorlds;
  /** A/B side: also put the isolation env on this process for the runs (a kernel older than the `env` option inherits it). */
  readonly applyEnvToProcess?: boolean;
}

export interface SimKitRunResult {
  readonly receipt: SimKitReceipt;
  readonly receiptPath: string | null;
  readonly graphStatus: string;
  readonly isolation: { readonly root: string; readonly ports: readonly number[] } | null;
}

/** «1..5» · «3» · «1,3,7» → seeds. Throws on anything else (no silent default). */
export function parseSeeds(text: string): number[] {
  const range = /^(\d+)\.\.(\d+)$/u.exec(text.trim());
  if (range) {
    const [from, to] = [Number(range[1]), Number(range[2])];
    if (to < from) throw new Error(`--seeds ${text}: range is empty`);
    return Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }
  if (/^\d+(?:,\d+)*$/u.test(text.trim())) {
    const seeds = text.trim().split(',').map(Number);
    if (new Set(seeds).size !== seeds.length) throw new Error(`--seeds ${text}: duplicate seed`);
    return seeds;
  }
  throw new Error(`--seeds must be N..M, N or N,M,…: ${text}`);
}

function gitHead(cwd: string): string | null {
  const run = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd, encoding: 'utf8' });
  const sha = run.stdout?.trim() ?? '';
  return run.status === 0 && /^[0-9a-f]{40}$/u.test(sha) ? sha : null;
}

/** null = this host can run the network-zero sandbox · else the first line of why not. */
function sandboxProblem(root: string): string | null {
  try { sandboxedRunnerCommand(root, process.cwd()); return null; }
  catch (error) { return (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200); }
}

const stamp = (): string => new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14);

/** Do not put sim universes under the protected operational instance, even when TMPDIR points there. */
export function simKitDefaultParent(temporaryRoot: string, stateDir: string): string {
  return join(isInsideOpsRoot(temporaryRoot) ? join(homedir(), '.cache') : temporaryRoot, stateDir);
}

/** Find a safe host-wide lock parent when the inherited temporary root is protected. */
function simKitLockParent(temporaryRoot: string): string | undefined {
  if (!isInsideOpsRoot(temporaryRoot)) return undefined;
  const env = { ...process.env };
  delete env.TMPDIR;
  delete env.TMP;
  delete env.TEMP;
  const result = spawnSync(process.execPath, ['-e', "process.stdout.write(require('node:os').tmpdir())"], { env, encoding: 'utf8' });
  const fallback = result.stdout?.trim();
  if (result.status !== 0 || !fallback || !isAbsolute(fallback) || isInsideOpsRoot(fallback)) {
    throw new Error('simkit: no safe temporary directory outside the operational instance');
  }
  return fallback;
}

async function pool<T>(items: readonly T[], width: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(width, items.length)) }, async () => {
    while (next < items.length) { const item = items[next++]!; await work(item); }
  }));
}

export async function runSimKit(options: SimKitRunOptions): Promise<SimKitRunResult> {
  const policy = options.policy ?? loadSimKitPolicy();
  const packRoot = options.packRoot ?? SIM_WORLD_PACK_ROOT;
  const engine: SimWorldEngineOption = options.engine
    ?? (policy.run.engines.includes('legacy') && policy.run.engines.includes('graph') ? 'both' : (policy.run.engines[0] as SimWorldEngineOption | undefined) ?? 'both');
  const seeds = options.seeds ?? Array.from({ length: policy.run.defaultSeeds }, (_, i) => i + 1);
  const sourceHead = options.sourceHead === undefined ? gitHead(REPO_ROOT) : options.sourceHead;
  if (options.pr !== undefined && !sourceHead) throw new Error('simkit: --pr needs a git HEAD to bind the receipt to');
  // TMPDIR can point into the operational instance (for example a mission body). A sim universe there is
  // refused by ledger write guards. Keep default runs outside that tree rather than weakening the guard.
  const temporaryRoot = tmpdir();
  const fallbackRoot = options.parent === undefined ? simKitLockParent(temporaryRoot) : undefined;
  const defaultParent = simKitDefaultParent(temporaryRoot, policy.isolation.stateDir);
  const parent = options.parent ?? (isInsideOpsRoot(defaultParent) && fallbackRoot
    ? join(fallbackRoot, policy.isolation.stateDir) : defaultParent);
  // A re-run of the same PR head gets «-r<n>»: the name still binds the head ({pr}-{head12}-…) and never collides.
  const baseTag = options.pr !== undefined ? `${options.pr}-${sourceHead!.slice(0, 12)}` : `simkit-${stamp()}-${process.pid}`;
  let runTag = baseTag;
  for (let n = 2; existsSync(join(parent, runTag)); n++) runTag = `${baseTag}-r${n}`;
  const publish = options.publish ?? ((summaryPath: string, runId: string) => publishSimReceipt(summaryPath, runId));

  let pack: SimKitPackRef | null = null;
  let isolation: SimIsolation | null = null;
  const rows: SimKitRunRow[] = [];
  const events: string[] = [];
  let receipt: SimKitReceipt | null = null;
  let mode: 'sandbox' | 'inline' = options.isolate ?? 'sandbox';

  const handlers: Record<string, InProcessHandler> = {
    'simkit-setup': async () => {
      try {
        pack = resolveSimKitPackRef(options.ref, { ...(options.world ? { world: options.world } : {}), packRoot });
        if (options.onlyScenes) {
          const missing = options.onlyScenes.filter((scene) => !pack!.scenes.includes(scene));
          if (missing.length > 0 || options.onlyScenes.length === 0) throw new Error(`scenes not in ${options.ref}: ${missing.join(', ') || '(none given)'}`);
          pack = { ...pack, scenes: pack.scenes.filter((scene) => options.onlyScenes!.includes(scene)) };
        }
        isolation = await allocateSimIsolation(runTag, parent, policy.isolation,
          fallbackRoot ? { ...options.isolationDeps, lockParent: options.isolationDeps?.lockParent ?? fallbackRoot } : options.isolationDeps);
        if (options.isolate === undefined) {
          const why = (options.sandboxAvailable ?? sandboxProblem)(isolation.root);
          if (why) { mode = 'inline'; events.push(`sandbox-unavailable: ran inline without the OS network wall (${why})`); }
        }
        return { ok: true, outcome: 'ok', result: { world: pack.world, scenes: pack.scenes, ports: isolation.ports } };
      } catch (error) {
        events.push(`setup: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: true, outcome: 'fail', error: String(error) };
      }
    },
    'simkit-run-seeds': async () => {
      const iso = isolation!; const p = pack!;
      const startedAt = performance.now();
      // Explicit shard paths can carry replay inputs alongside the registered scene id.
      const packFile = p.kind === 'shard' && /\.ya?ml$/iu.test(p.ref) ? resolve(p.ref) : '';
      const jobs = seeds.flatMap((seed) => p.scenes.map((scene) => ({ seed, scene })));
      try {
        if (options.applyEnvToProcess) Object.assign(process.env, iso.env());
        // inline runs share this process's env and test root (kernel withEnv) → one at a time
        await pool(jobs, mode === 'inline' ? 1 : options.parallel ?? policy.run.parallel, async ({ seed, scene }) => {
          const runId = `${runTag}-s${seed}-${scene}`;
          const summary = await (options.runWorlds ?? runSimWorlds)({ worldId: p.world, seed, engine, only: scene, stateRoot: iso.root, runId, packRoot,
            expectBaseFile: null, configDir: iso.configDir, env: { ...iso.env(), ELANOUS_SIMKIT_PACK_FILE: packFile }, isolate: mode, packKillMs: policy.run.sceneKillMs });
          const published = options.pr !== undefined ? publish(summary.summaryPath, runId) : null;
          const row = rowFromSummary(seed, scene, summary, published, policy.judge.passVerdicts);
          rows.push(row);
          options.onRow?.(row);
        });
      } catch (error) {
        events.push(`run: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: true, outcome: 'fail', error: String(error) };
      }
      const wallMs = Math.round(performance.now() - startedAt);
      if (wallMs > policy.run.wallBudgetMs) events.push(`over-budget: ${wallMs}ms > ${policy.run.wallBudgetMs}ms`);
      return { ok: true, outcome: 'ok', result: { runs: rows.length, wallMs } };
    },
    'simkit-verify': async () => {
      receipt = makeReceipt();
      return { ok: true, outcome: receipt.verdict, result: { verdict: receipt.verdict, why: receipt.why } };
    },
    'simkit-release': async () => {
      (isolation as SimIsolation | null)?.release();
      return { ok: true, outcome: 'ok' };
    },
  };
  const order = (row: SimKitRunRow) => `${String(row.seed).padStart(8, '0')}:${pack!.scenes.indexOf(row.scene)}`;
  const makeReceipt = (): SimKitReceipt => buildSimKitReceipt({ ref: options.ref, world: pack?.world ?? options.world ?? '?', scenes: pack?.scenes ?? [],
    seeds, engine, sourceHead, pr: options.pr ?? null, cell: options.cell ?? null,
    runs: [...rows].sort((a, b) => order(a).localeCompare(order(b))), minSeeds: options.pr !== undefined ? policy.judge.minSeeds : null, events, sandbox: mode });

  const graphsRoot = join(parent, '.graph-runs');
  mkdirSync(graphsRoot, { recursive: true });
  let graphStatus = 'error';
  try {
    const run = await runGraph(SIMKIT_RUN_GRAPH, { deps: { root: graphsRoot, inProcessHandlers: handlers }, quiet: true });
    graphStatus = run.status;
  } finally { (isolation as SimIsolation | null)?.release(); }
  const final = receipt ?? makeReceipt();
  let receiptPath: string | null = null;
  const iso = isolation as SimIsolation | null;
  if (iso) {
    receiptPath = join(iso.root, 'simkit-receipt.json');
    writeFileSync(receiptPath, `${JSON.stringify(final, null, 2)}\n`);
  }
  return { receipt: final, receiptPath, graphStatus, isolation: iso ? { root: iso.root, ports: iso.ports } : null };
}
