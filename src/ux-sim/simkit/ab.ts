// SIMKIT-AB-COMPARE — `eln sim ab <pack> --a <ref> --b <ref> [--a-env K=V] [--b-env K=V]` (내부 문서 `SIMKIT` §3).
//
// S: tonight's «Elan alone vs organs» A/B (#42334) was a hand-written sim with its own table; every A/B needs that again.
// C: a dev question «is branch B better than main?» was answered by a real run per side (hours, noisy) or by eye.
// A: one graph (graphs/sim/simkit-ab.yaml): checkout → run-a → run-b → compare → decide (rule decision node, rules in
//    graphs/policies/simkit.yaml ab.decision) → cleanup. Each side runs `sim run` with its OWN kernel and scene modules
//    (scripts/simkit-side.ts) at its ref, in its own isolation, same seeds and engine. Receipt simkit-ab@1.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluateDecisionNode } from '../../graph-runner/decision-node.js';
import type { InProcessHandler } from '../../graph-runner/in-process-registry.js';
import { runGraph } from '../../graph-runner/runner.js';
import { canonicalJson } from '../sim-world/recorder.js';
import type { SimWorldEngineOption } from '../sim-world/types.js';
import { loadSimKitPolicy, type SimKitPolicy } from './policy.js';
import type { SimKitReceipt } from './receipt.js';
import type { SimKitAbVerdict } from './ab-verdict.js';

export const SIMKIT_AB_GRAPH = resolve(import.meta.dir, '../../../graphs/sim/simkit-ab.yaml');
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SIDE_RUNNER = join(REPO_ROOT, 'scripts/simkit-side.ts');

export interface SimKitAbSideInput { readonly ref: string; readonly env?: Readonly<Record<string, string>> }
export interface SimKitAbOptions {
  readonly pack: string;
  readonly world?: string;
  readonly a: SimKitAbSideInput;
  readonly b: SimKitAbSideInput;
  readonly seeds: readonly number[];
  readonly engine: SimWorldEngineOption;
  readonly parent?: string;
  readonly policy?: SimKitPolicy;
  /** Test seam: run one side (default: spawn scripts/simkit-side.ts in the side's checkout). */
  readonly runSide?: (side: 'a' | 'b', dir: string, sha: string | null, env: Readonly<Record<string, string>>) => Promise<SimKitReceipt>;
  /** Test seam: git in this repo. */
  readonly git?: (args: readonly string[], cwd: string) => { status: number; stdout: string; stderr: string };
}

export interface SimKitAbSide {
  readonly ref: string;
  readonly sha: string | null;
  readonly dir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly receipt: SimKitReceipt | null;
  readonly error: string | null;
}
export interface SimKitAbAxes {
  readonly a: Readonly<Record<string, number>>;
  readonly b: Readonly<Record<string, number>>;
  /** Decision input: only measured keys are present (an unmeasured axis is absent, never 0). */
  readonly input: Readonly<Record<string, number>>;
  readonly bNewFailures: readonly string[];
}
export interface SimKitAbReceipt {
  readonly schema: 'simkit-ab@1';
  readonly pack: string;
  readonly seeds: readonly number[];
  readonly engine: string;
  readonly a: SimKitAbSide;
  readonly b: SimKitAbSide;
  readonly axes: SimKitAbAxes | null;
  readonly decision: { readonly choice: string | null; readonly rationale: string; readonly matchedRule: string | null; readonly inputHash: string } | null;
  readonly verdict: SimKitAbVerdict;
  readonly graphStatus: string;
  readonly digest: string;
  readonly wallMs: number;
}

const defaultGit = (args: readonly string[], cwd: string) => {
  const r = spawnSync('git', [...args], { cwd, encoding: 'utf8' });
  return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

/** Per-side numbers the axes are computed from (pure). */
export function sideNumbers(receipt: SimKitReceipt): Record<string, number> {
  const m = receipt.totals.metrics;
  const okHintFree = receipt.runs.filter((run) => run.ok && run.metrics.hints === 0).length;
  return {
    runs: receipt.totals.runs, pass: receipt.totals.pass, failures: receipt.totals.failures, wallMs: receipt.totals.wallMs,
    hintFreeRuns: okHintFree,
    ...Object.fromEntries(Object.entries(m).map(([k, v]) => [`m.${k}`, v])),
  };
}

const round = (value: number): number => Math.round(value * 1e9) / 1e9;

/** Axes for the decision node (pure). Keys absent when a side did not measure them. */
export function compareSides(a: SimKitReceipt, b: SimKitReceipt, policy: Pick<SimKitPolicy['ab'], 'tieBand' | 'maxCostRatio'>): SimKitAbAxes {
  const coverage = (receipt: SimKitReceipt): Set<string> => {
    const keys = receipt.runs.map((run) => JSON.stringify([run.scene, run.seed]));
    const unique = new Set(keys);
    if (!keys.length || unique.size !== keys.length || receipt.totals.runs !== keys.length ||
        receipt.runs.some((run) => !run.scene || !Number.isSafeInteger(run.seed)))
      throw new Error('A/B coverage is empty, duplicated, or invalid');
    return unique;
  };
  const aCoverage = coverage(a); const bCoverage = coverage(b);
  if (aCoverage.size !== bCoverage.size || [...aCoverage].some((key) => !bCoverage.has(key)))
    throw new Error('A/B coverage differs between sides');
  const na = sideNumbers(a); const nb = sideNumbers(b);
  const input: Record<string, number> = {};
  const rate = (n: Record<string, number>, useTasks: boolean) => useTasks ? n['m.completed']! / n['m.tasks']! : (n.runs ? n.pass! / n.runs : 0);
  const useTasks = [na, nb].every((n) => typeof n['m.completed'] === 'number' && (n['m.tasks'] ?? 0) > 0);
  input.completion_a = round(rate(na, useTasks)); input.completion_b = round(rate(nb, useTasks));
  input.completion_delta = round(input.completion_b - input.completion_a);
  input.hint_free_delta = round((nb.runs ? nb.hintFreeRuns! / nb.runs : 0) - (na.runs ? na.hintFreeRuns! / na.runs : 0));
  const axis = (ratio: number) => (ratio < 1 - policy.tieBand ? -1 : ratio > 1 + policy.tieBand ? 1 : 0);
  const timeKey = typeof na['m.timeMs'] === 'number' && typeof nb['m.timeMs'] === 'number' ? 'm.timeMs' : 'wallMs';
  if (na[timeKey]! > 0) { input.time_ratio = round(nb[timeKey]! / na[timeKey]!); input.time_axis = axis(input.time_ratio); }
  input.time_from_metric = timeKey === 'm.timeMs' ? 1 : 0;
  if (typeof na['m.costUsd'] === 'number' && typeof nb['m.costUsd'] === 'number' && na['m.costUsd'] > 0) {
    input.cost_ratio = round(nb['m.costUsd'] / na['m.costUsd']);
    input.cost_axis = axis(input.cost_ratio);
    input.cost_over_cap = input.cost_ratio > policy.maxCostRatio ? 1 : 0;
  }
  for (const [metric, key] of [
    ['contrastFailures', 'contrast_failures_delta'],
    ['touchTargetFailures', 'touch_target_failures_delta'],
    ['overflowCount', 'overflow_count_delta'],
    ['clickCount', 'click_count_delta'],
  ] as const) {
    const av = na[`m.${metric}`]; const bv = nb[`m.${metric}`];
    if (typeof av === 'number' && typeof bv === 'number') input[key] = round(bv - av);
  }
  const aOk = new Set(a.runs.filter((run) => run.ok).map((run) => `${run.scene}@${run.seed}`));
  const bNewFailures = b.runs.filter((run) => !run.ok && aOk.has(`${run.scene}@${run.seed}`)).map((run) => `${run.scene}@${run.seed}`);
  input.b_new_failures = bNewFailures.length;
  return { a: na, b: nb, input, bNewFailures };
}

function linkNodeModules(dir: string): void {
  const own = join(REPO_ROOT, 'node_modules');
  const target = join(dir, 'node_modules');
  if (!existsSync(target) && existsSync(own) && statSync(own).isDirectory()) symlinkSync(own, target, 'dir');
}

function spawnSide(dir: string, request: object, env: Readonly<Record<string, string>>, timeoutMs: number): Promise<SimKitReceipt> {
  return new Promise((resolveSide, reject) => {
    const child = spawn(process.execPath, [SIDE_RUNNER], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env, ELANOUS_SIMKIT_SIDE_REQUEST: JSON.stringify(request) } });
    let stdout = ''; let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const last = stdout.trim().split('\n').at(-1) ?? '';
      if (code !== 0 || !last.startsWith('{')) { reject(new Error(`side exited ${signal ?? code}: ${(stderr.trim().split('\n').at(-1) ?? '').slice(0, 300)}`)); return; }
      try { resolveSide(JSON.parse(last) as SimKitReceipt); } catch (error) { reject(error); }
    });
  });
}

export async function runSimKitAb(options: SimKitAbOptions): Promise<{ receipt: SimKitAbReceipt; receiptPath: string }> {
  const startedAt = performance.now();
  const policy = options.policy ?? loadSimKitPolicy();
  const git = options.git ?? defaultGit;
  const parent = options.parent ?? join(tmpdir(), policy.isolation.stateDir);
  const tag = `ab-${new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14)}-${process.pid}`;
  const abRoot = join(parent, policy.ab.worktreeDir, tag);
  mkdirSync(abRoot, { recursive: true });
  const made: string[] = [];
  const sides: Record<'a' | 'b', { ref: string; sha: string | null; dir: string; env: Readonly<Record<string, string>>; receipt: SimKitReceipt | null; error: string | null }> = {
    a: { ref: options.a.ref, sha: null, dir: '', env: options.a.env ?? {}, receipt: null, error: null },
    b: { ref: options.b.ref, sha: null, dir: '', env: options.b.env ?? {}, receipt: null, error: null },
  };
  let axes: SimKitAbAxes | null = null;
  let decision: SimKitAbReceipt['decision'] = null;

  const checkoutSide = (side: 'a' | 'b'): string | null => {
    const s = sides[side];
    if (existsSync(s.ref) && statSync(s.ref).isDirectory()) {
      s.dir = resolve(s.ref);
      const head = git(['rev-parse', 'HEAD'], s.dir);
      s.sha = head.status === 0 ? head.stdout.trim() : null;
      return null;
    }
    const sha = git(['rev-parse', '--verify', '--quiet', `${s.ref}^{commit}`], REPO_ROOT);
    if (sha.status !== 0) return `${side}: ref ${s.ref} is not a commit`;
    s.sha = sha.stdout.trim();
    const current = git(['rev-parse', 'HEAD'], REPO_ROOT);
    const dirty = git(['status', '--porcelain', '--untracked-files=no'], REPO_ROOT);
    // HEAD of this clean checkout = measure it in place (no worktree, no copy).
    if (current.status === 0 && current.stdout.trim() === s.sha && dirty.status === 0 && dirty.stdout.trim() === '') { s.dir = REPO_ROOT; return null; }
    const other = side === 'a' ? sides.b : sides.a;
    if (other.sha === s.sha && other.dir) { s.dir = other.dir; return null; }
    s.dir = join(abRoot, side);
    const add = git(['worktree', 'add', '--detach', s.dir, s.sha], REPO_ROOT);
    if (add.status !== 0) return `${side}: git worktree add failed: ${add.stderr.trim().split('\n').at(-1)}`;
    made.push(s.dir);
    linkNodeModules(s.dir);
    return null;
  };
  const runSide = async (side: 'a' | 'b') => {
    const s = sides[side];
    try {
      s.receipt = options.runSide
        ? await options.runSide(side, s.dir, s.sha, s.env)
        : await spawnSide(s.dir, { sideRoot: s.dir, ref: options.pack, ...(options.world ? { world: options.world } : {}), seeds: options.seeds,
          engine: options.engine, parent: join(abRoot, `${side}-runs`), sourceHead: s.sha }, s.env, policy.ab.sideTimeoutMs);
      return { ok: true, outcome: 'ok' };
    } catch (error) {
      s.error = error instanceof Error ? error.message : String(error);
      return { ok: true, outcome: 'fail', error: s.error };
    }
  };
  const handlers: Record<string, InProcessHandler> = {
    'simkit-ab-checkout': async () => {
      const problem = checkoutSide('a') ?? checkoutSide('b');
      if (problem) { sides.a.error ??= problem; return { ok: true, outcome: 'fail', error: problem }; }
      return { ok: true, outcome: 'ok', result: { a: sides.a.sha, b: sides.b.sha } };
    },
    'simkit-ab-run-a': () => runSide('a'),
    'simkit-ab-run-b': () => runSide('b'),
    'simkit-ab-compare': async () => {
      try {
        axes = compareSides(sides.a.receipt!, sides.b.receipt!, policy.ab);
        return { ok: true, outcome: 'ok', result: axes.input };
      } catch (error) {
        sides.b.error = error instanceof Error ? error.message : String(error);
        return { ok: true, outcome: 'fail', error: sides.b.error };
      }
    },
    'simkit-ab-decide': async () => {
      const evaluated = await evaluateDecisionNode({ spec: policy.ab.decision, input: (axes as SimKitAbAxes | null)?.input ?? {} });
      decision = { choice: evaluated.choice ?? null, rationale: evaluated.rationale, matchedRule: evaluated.matchedRule ?? null, inputHash: evaluated.inputHash };
      return { ok: true, outcome: evaluated.ok && evaluated.choice ? evaluated.choice : 'failed', result: decision };
    },
    'simkit-ab-cleanup': async () => {
      for (const dir of made.reverse()) git(['worktree', 'remove', '--force', dir], REPO_ROOT);
      return { ok: true, outcome: 'ok' };
    },
  };
  const graphsRoot = join(abRoot, '.graph-runs');
  mkdirSync(graphsRoot, { recursive: true });
  let graphStatus = 'error';
  try {
    graphStatus = (await runGraph(SIMKIT_AB_GRAPH, { deps: { root: graphsRoot, inProcessHandlers: handlers }, quiet: true })).status;
  } finally {
    // a throw inside the runner must not leak a worktree
    for (const dir of made) if (existsSync(dir)) git(['worktree', 'remove', '--force', dir], REPO_ROOT);
  }
  const d = decision as SimKitAbReceipt['decision'];
  const choice = d?.choice;
  const verdict: SimKitAbReceipt['verdict'] = choice === 'b-better' || choice === 'a-better' || choice === 'tie' || choice === 'b-regressed' ? choice : 'error';
  const stable = { pack: options.pack, seeds: options.seeds, engine: options.engine, a: { sha: sides.a.sha, env: sides.a.env, digest: sides.a.receipt?.digest ?? null },
    b: { sha: sides.b.sha, env: sides.b.env, digest: sides.b.receipt?.digest ?? null }, verdict };
  const receipt: SimKitAbReceipt = { schema: 'simkit-ab@1', pack: options.pack, seeds: options.seeds, engine: options.engine,
    a: { ...sides.a }, b: { ...sides.b }, axes, decision: d, verdict, graphStatus,
    digest: createHash('sha256').update(canonicalJson(stable)).digest('hex'), wallMs: Math.round(performance.now() - startedAt) };
  const receiptPath = join(abRoot, 'simkit-ab-receipt.json');
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  return { receipt, receiptPath };
}

export function formatSimKitAb(receipt: SimKitAbReceipt): string {
  const side = (s: SimKitAbSide) => s.receipt
    ? `pass ${s.receipt.totals.pass}/${s.receipt.totals.runs} · ${Object.entries(s.receipt.totals.metrics).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => `${k}=${Number(v.toFixed(4))}`).join(' ')}`
    : `error ${s.error ?? 'not run'}`;
  const env = (s: SimKitAbSide) => Object.entries(s.env).map(([k, v]) => ` ${k}=${v}`).join('');
  return [`${receipt.verdict.toUpperCase()} ${receipt.pack} · ${receipt.seeds.length} seed (${receipt.engine}) · ${receipt.wallMs}ms`,
    `  A ${receipt.a.ref}${env(receipt.a)} @${(receipt.a.sha ?? '?').slice(0, 12)} · ${side(receipt.a)}`,
    `  B ${receipt.b.ref}${env(receipt.b)} @${(receipt.b.sha ?? '?').slice(0, 12)} · ${side(receipt.b)}`,
    ...(receipt.axes ? [`  axes ${Object.entries(receipt.axes.input).map(([k, v]) => `${k}=${v}`).join(' ')}`] : []),
    ...(receipt.axes?.bNewFailures.length ? [`  B new failures: ${receipt.axes.bNewFailures.join(', ')}`] : []),
    ...(receipt.decision ? [`  decision ${receipt.decision.choice ?? 'none'} — ${receipt.decision.rationale}`] : [])].join('\n');
}
