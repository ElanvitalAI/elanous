// simkit-receipt@1 — one receipt per `eln sim run <pack>` (all seeds × scenes), built from the kernel summaries it ran.
// The kernel's per-run summary.json files stay the judge's evidence (sim-evidence.ts reads them as they are); this receipt
// is the agent-facing roll-up: verdict · counts · metrics · digest · and, with --cell, the E4 line the butler signs on.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from '../sim-world/recorder.js';
import type { SimWorldSummary } from '../sim-world/types.js';

export const SIMKIT_METRIC_EVENT = 'simkit.metric';

export interface SimKitRunRow {
  readonly seed: number;
  readonly scene: string;
  readonly runId: string;
  readonly summaryPath: string;
  /** pass = every engine pass/promoted · xfail = a registered red scene failing for its registered reason · fail = anything else. */
  readonly status: 'pass' | 'xfail' | 'fail' | 'not-measured';
  readonly ok: boolean;
  /** engine → kernel verdict for this scene on this seed. */
  readonly verdicts: Readonly<Record<string, string>>;
  readonly firstDiff: string | null;
  readonly wallMs: number;
  /** Summed numeric fields of the scene's `simkit.metric` events (all engines). */
  readonly metrics: Readonly<Record<string, number>>;
  readonly published: string | null;
}

export interface SimKitReceipt {
  readonly schema: 'simkit-receipt@1';
  readonly ref: string;
  readonly world: string;
  readonly scenes: readonly string[];
  readonly seeds: readonly number[];
  readonly engine: string;
  /** sandbox = OS network-zero process per scene run · inline = this process (unit tests, or no OS sandbox on this host). */
  readonly sandbox: 'sandbox' | 'inline';
  readonly sourceHead: string | null;
  readonly pr: number | null;
  readonly cell: string | null;
  readonly runs: readonly SimKitRunRow[];
  readonly totals: {
    readonly runs: number;
    readonly pass: number;
    readonly xfail: number;
    readonly failures: number;
    readonly wallMs: number;
    readonly metrics: Readonly<Record<string, number>>;
  };
  /** green = ≥ 1 passing run · 0 failing runs (xfail is reported, never counted as a pass) · with --pr every scene has ≥ minSeeds
   *  passing seeds.
   *  expected-red = a complete --cell run with only registered xfails and no PR passing-seed requirement. */
  readonly verdict: 'green' | 'expected-red' | 'red' | 'not-measured';
  readonly why: readonly string[];
  readonly events: readonly string[];
  /** sha256 over the deterministic part (scenes · seeds · verdicts · metrics) — same inputs ⇒ same digest. */
  readonly digest: string;
  /** «E4 sim 층 — … · 칸 <cell> · … · rc 0» — on green and expected-red receipts with --cell (judge-butler done-when simEvidenceLine). */
  readonly e4: string | null;
}

/** Sum the numeric fields of `simkit.metric` events in one scene run dir's events.jsonl. Missing file → {}. */
export function readSceneMetrics(dir: string): Record<string, number> {
  const file = join(dir, 'events.jsonl');
  if (!existsSync(file)) return {};
  const sums: Record<string, number> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let row: { kind?: unknown; data?: unknown };
    try { row = JSON.parse(line) as typeof row; } catch { continue; }
    if (row.kind !== SIMKIT_METRIC_EVENT || !row.data || typeof row.data !== 'object') continue;
    for (const [key, value] of Object.entries(row.data as Record<string, unknown>))
      if (typeof value === 'number' && Number.isFinite(value)) sums[key] = (sums[key] ?? 0) + value;
  }
  return sums;
}

export function addMetrics(into: Record<string, number>, add: Readonly<Record<string, number>>): Record<string, number> {
  for (const [key, value] of Object.entries(add)) into[key] = (into[key] ?? 0) + value;
  return into;
}

/** One SimKitRunRow from a kernel summary of a `--only <scene>` run. */
export function rowFromSummary(seed: number, scene: string, summary: SimWorldSummary & { readonly summaryPath: string }, published: string | null,
  passVerdicts: readonly string[] = ['pass', 'promoted']): SimKitRunRow {
  const own = summary.scenarios.filter((row) => row.scenario === scene);
  const verdicts: Record<string, string> = {};
  const metrics: Record<string, number> = {};
  for (const row of own) { verdicts[row.engine] = row.verdict; addMetrics(metrics, readSceneMetrics(row.dir)); }
  const firstDiff = own.find((row) => row.diffFirstLine)?.diffFirstLine
    ?? (summary.ok ? null : summary.events.find((event) => event.kind !== 'only-filtered')?.detail ?? null);
  const engines = Object.values(verdicts);
  const status = !summary.ok || engines.length === 0 ? 'fail' as const
    : engines.every((v) => passVerdicts.includes(v)) ? 'pass' as const
    : engines.every((v) => passVerdicts.includes(v) || v === 'xfail') ? 'xfail' as const : 'fail' as const;
  return { seed, scene, runId: summary.runId, summaryPath: summary.summaryPath, status, ok: status === 'pass', verdicts, firstDiff,
    wallMs: own.reduce((sum, row) => sum + row.wallMs, 0), metrics, published };
}

export function buildSimKitReceipt(input: {
  readonly ref: string; readonly world: string; readonly scenes: readonly string[]; readonly seeds: readonly number[]; readonly engine: string;
  readonly sourceHead: string | null; readonly pr: number | null; readonly cell: string | null; readonly runs: readonly SimKitRunRow[];
  readonly minSeeds: number | null; readonly events?: readonly string[]; readonly sandbox?: 'sandbox' | 'inline';
}): SimKitReceipt {
  const why: string[] = [];
  for (const run of input.runs) if (run.status === 'fail') why.push(`${run.scene} seed ${run.seed}: ${run.firstDiff ?? (Object.entries(run.verdicts).map(([e, v]) => `${e}=${v}`).join(' ') || 'not measured')}`);
  const passing = input.runs.filter((run) => run.status === 'pass').length;
  const unmeasured = input.runs.filter((run) => run.status === 'not-measured');
  for (const run of unmeasured) why.push(`${run.scene} seed ${run.seed}: ${run.firstDiff ?? 'not measured'}`);
  const xfails = input.runs.filter((run) => run.status === 'xfail').length;
  const expectedRed = Boolean(input.cell) && input.minSeeds === null
    && xfails > 0 && xfails === input.runs.length && xfails === input.scenes.length * input.seeds.length;
  if (!expectedRed && input.runs.length > 0 && passing === 0) why.push(`no passing run${xfails ? ` (${xfails} xfail — a registered red scene is not a pass)` : ''}`);
  if (input.minSeeds !== null) {
    for (const scene of input.scenes) {
      const seedsOk = new Set(input.runs.filter((run) => run.scene === scene && run.ok).map((run) => run.seed)).size;
      if (seedsOk < input.minSeeds) why.push(`${scene}: ${seedsOk} passing seed(s) < ${input.minSeeds} the judge needs`);
    }
  }
  if (input.runs.length === 0) why.push('no run was measured');
  const metrics: Record<string, number> = {};
  for (const run of input.runs) addMetrics(metrics, run.metrics);
  const totals = { runs: input.runs.length, pass: passing, xfail: xfails,
    failures: input.runs.filter((run) => run.status === 'fail').length,
    wallMs: input.runs.reduce((sum, run) => sum + run.wallMs, 0), metrics };
  const verdict = totals.failures > 0 ? 'red' : unmeasured.length > 0 ? 'not-measured' : why.length > 0 ? 'red' : expectedRed ? 'expected-red' : 'green';
  const stable = { world: input.world, scenes: input.scenes, seeds: input.seeds, engine: input.engine,
    runs: input.runs.map((run) => ({ seed: run.seed, scene: run.scene, status: run.status, verdicts: run.verdicts, metrics: run.metrics })) };
  const digest = createHash('sha256').update(canonicalJson(stable)).digest('hex');
  const head12 = input.sourceHead ? input.sourceHead.slice(0, 12) : 'unknown';
  const e4Status = expectedRed ? ` · expected-red ${totals.xfail} · unexpected ${totals.failures}` : '';
  const e4 = (verdict === 'green' || verdict === 'expected-red') && input.cell
    ? `E4 sim 층 — runId ${input.runs[0]?.runId ?? 'none'} · head ${head12} · 칸 ${input.cell} · eln sim run ${input.ref} · ${input.scenes.length} scene × ${input.seeds.length} seed · pass ${totals.pass}/${totals.runs}${e4Status} · digest ${digest.slice(0, 12)} · rc 0`
    : null;
  return { schema: 'simkit-receipt@1', ref: input.ref, world: input.world, scenes: input.scenes, seeds: input.seeds, engine: input.engine, sandbox: input.sandbox ?? 'sandbox',
    sourceHead: input.sourceHead, pr: input.pr, cell: input.cell, runs: input.runs, totals, verdict, why, events: input.events ?? [], digest, e4 };
}

/** Human line per receipt (CLI default output). */
export function formatSimKitReceipt(receipt: SimKitReceipt): string {
  const metricText = Object.entries(receipt.totals.metrics).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${Number(v.toFixed(4))}`).join(' ');
  return [`${receipt.verdict.toUpperCase()} ${receipt.world}:${receipt.ref} · ${receipt.scenes.length} scene × ${receipt.seeds.length} seed (${receipt.engine})`
    + ` · pass ${receipt.totals.pass}/${receipt.totals.runs}${receipt.totals.xfail ? ` · xfail ${receipt.totals.xfail}` : ''} · ${receipt.totals.wallMs}ms${metricText ? ` · ${metricText}` : ''} · digest ${receipt.digest.slice(0, 12)}`,
  ...receipt.why.map((line) => `  ✗ ${line}`), ...receipt.events.map((line) => `  ! ${line}`), ...(receipt.e4 ? [`  ${receipt.e4}`] : [])].join('\n');
}
