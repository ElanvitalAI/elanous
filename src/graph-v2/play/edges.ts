// WEAVE-PLAY-EDGE-GEN (M0) · 내부 문서 `RFC-sim-edge-creator` §3b — edge scenarios for one weave, from a seed.
//
// S: a weave that passes its one happy Play can still hang, loop or post twice when an outside service fails or is slow.
// C: the Play already runs any assumption set in the sim world; the RFC's axes (X1 node result · flaky boundary · clock) are
//    all expressible as assumption-set changes — no new runner hook.
// Q: N edge scenarios, the same list for the same seed, each judged by invariants, as a pass-rate table?
// A: `generateEdgeScenarios` picks (axis × target) pairs with a seeded shuffle (no Math.random) and rewrites the set per axis;
//    `runEdgeScenarios` plays each and judges three invariants — settled (I1-ish: a declared terminal or needs-human, never a
//    throw) · visitsWithinCap (I3: no node over its declared maxVisits) · effectsOnce (I7: an outside send at most once per
//    idempotency key). Caps and counts come from graphs/policies/weave-play.yaml.
//
// 세 얼굴: 관측 = one EdgeRow per scenario (axis · target · status · invariants · playId) / 판단 근거 = the three invariants over
//          the Play's own facts (path · boundary calls) / 수복과 인계 = count over the policy cap is refused before any Play.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { EdgeAxis, EdgeReport, EdgeRow, PlayAssumptionSet, PlayStub } from '../../nexus/api/weave-play-wire.js';
import { loadPlayGraph, playDir, playWeave, type PlayDetail } from './play.js';
import { loadWeavePlayPolicy, type WeavePlayPolicy } from './policy.js';
import type { ScreenRecording } from './screen-recording.js';

export interface EdgeScenario {
  readonly id: string;
  readonly seed: number;
  readonly axis: EdgeAxis;
  readonly target: string;
  readonly set: PlayAssumptionSet;
}

/** mulberry32 — a tiny deterministic generator (same seed → same sequence on every host). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Boundary-backed nodes (a `requires:` contract) are where an outside world can fail; a graph with none uses every
 *  non-terminal node. */
function edgeTargets(yaml: string): string[] {
  const { template } = loadPlayGraph(yaml);
  const terminals = new Set(template.terminalNodes);
  const nodes = template.nodes.filter(n => !terminals.has(n.nodeId));
  const boundary = nodes.filter(n => typeof n.requires === 'string');
  return (boundary.length ? boundary : nodes).map(n => n.nodeId);
}

function applyAxis(set: PlayAssumptionSet, axis: EdgeAxis, target: string, policy: WeavePlayPolicy, rowSeed: number): PlayAssumptionSet {
  const stubs = (extra: PlayStub) => ({ ...(set.stubs ?? {}), [target]: { ...(set.stubs?.[target] ?? {}), ...extra } });
  const name = `${set.name} · ${axis}:${target}`;
  switch (axis) {
    case 'node-fail': return { ...set, name, seed: rowSeed, stubs: stubs({ ok: false, outcome: 'fail' }) };
    case 'node-timeout': return { ...set, name, seed: rowSeed, stubs: stubs({ delayMs: policy.sim.nodeTimeoutMs + policy.edges.timeoutOvershootMs }) };
    case 'flaky-boundary': return { ...set, name, seed: rowSeed, failFirst: { ...(set.failFirst ?? {}), [target]: policy.edges.flakyFailFirst } };
    case 'empty-trigger': return { ...set, name, seed: rowSeed, trigger: {} };
    case 'clock-skew': {
      const start = Date.parse(set.clock && set.clock !== 'now' ? set.clock : policy.sim.defaultClock);
      return { ...set, name, seed: rowSeed, clock: new Date(start + policy.edges.clockSkewMs).toISOString() };
    }
  }
}

/** N scenarios from a seed — the same (graph, set, count, seed, policy) always gives the same list. */
export function generateEdgeScenarios(yaml: string, set: PlayAssumptionSet, opts: { readonly count: number; readonly seed: number; readonly policy?: WeavePlayPolicy }): EdgeScenario[] {
  const policy = opts.policy ?? loadWeavePlayPolicy();
  if (!Number.isSafeInteger(opts.count) || opts.count < 1) throw new Error(`edge-count-invalid: ${opts.count}`);
  if (opts.count > policy.edges.maxCount) throw new Error(`edge-count-over-cap: ${opts.count} > ${policy.edges.maxCount} (graphs/policies/weave-play.yaml edges.max_count)`);
  if (!Number.isSafeInteger(opts.seed) || opts.seed < 0) throw new Error(`edge-seed-invalid: ${opts.seed}`);
  const targets = edgeTargets(yaml);
  const pool: Array<{ axis: EdgeAxis; target: string }> = [];
  for (const axis of policy.edges.axes) {
    if (axis === 'empty-trigger') pool.push({ axis, target: 'trigger' });
    else if (axis === 'clock-skew') pool.push({ axis, target: 'clock' });
    else for (const target of targets) pool.push({ axis, target });
  }
  const next = rng(opts.seed);
  const out: EdgeScenario[] = [];
  while (out.length < opts.count) {
    // One seeded shuffle per lap over the pool: every pair appears once before any repeats.
    const lap = [...pool];
    for (let i = lap.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [lap[i], lap[j]] = [lap[j]!, lap[i]!]; }
    const picked = new Set<number>();
    if (out.length === 0 && opts.count >= policy.edges.axes.length) {
      for (const axis of policy.edges.axes) {
        const idx = lap.findIndex((item, i) => !picked.has(i) && item.axis === axis);
        if (idx >= 0) {
          picked.add(idx);
          const pick = lap[idx]!;
          const rowSeed = Math.floor(next() * 0x7fffffff);
          out.push({ id: `${pick.axis}:${pick.target}#${out.length + 1}`, seed: rowSeed, axis: pick.axis, target: pick.target, set: applyAxis(set, pick.axis, pick.target, policy, rowSeed) });
        }
      }
    }
    for (const [idx, pick] of lap.entries()) {
      if (out.length >= opts.count) break;
      if (picked.has(idx)) continue;
      const rowSeed = Math.floor(next() * 0x7fffffff);
      out.push({ id: `${pick.axis}:${pick.target}#${out.length + 1}`, seed: rowSeed, axis: pick.axis, target: pick.target, set: applyAxis(set, pick.axis, pick.target, policy, rowSeed) });
    }
  }
  return out;
}

/** The three M0 invariants over one Play's facts. */
export function judgeEdgeInvariants(status: EdgeRow['status'], detail: PlayDetail): EdgeRow['invariants'] {
  const settled = status === 'needs-human' || (detail.lastNode !== null && detail.terminals.includes(detail.lastNode));
  const visitsWithinCap = Object.entries(detail.visits).every(([node, n]) => detail.visitCaps[node] === undefined || n <= detail.visitCaps[node]!);
  const effects = new Map<string, number>();
  for (const call of detail.calls) if (call.effectKey) effects.set(call.effectKey, (effects.get(call.effectKey) ?? 0) + 1);
  const effectsOnce = [...effects.values()].every(n => n <= 1);
  return { settled, visitsWithinCap, effectsOnce };
}

/** Why one edge Play never produced a `play.json` — kept under its Play id so the id in a badge still explains itself. */
export interface EdgeFailure { readonly playId: string; readonly graphId: string; readonly error: string; readonly lines?: readonly string[] }
/** Beside — not inside — the Play directory: a Play that died while its directory was being made has none to write into. */
const failureFile = (root: string, playId: string): string => { playDir(root, playId); return join(root, 'weave-play-failures', `${playId}.json`); };

function recordEdgeFailure(root: string, failure: EdgeFailure): void {
  try {
    const file = failureFile(root, failure.playId);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(failure, null, 2));
  } catch { /* disk trouble must not hide the row: it still carries the error text */ }
}

/** The recorded refusal or throw of an edge Play (undefined when the id has none) — `GET …/play/<playId>` reads it. */
export function readEdgeFailure(root: string, playId: string): EdgeFailure | undefined {
  try { return JSON.parse(readFileSync(failureFile(root, playId), 'utf8')) as EdgeFailure; }
  catch { return undefined; }
}

/** Generate and play N edge scenarios; a scenario whose Play is refused or throws is a failed row (never dropped). */
export async function runEdgeScenarios(input: {
  readonly yaml: string; readonly root: string; readonly set: PlayAssumptionSet; readonly count: number; readonly seed: number;
  readonly policy?: WeavePlayPolicy; readonly batch?: string;
  /** Observe actual boundary answers before the report reduces them to invariants. */
  readonly onPlayed?: (scenario: EdgeScenario, detail: PlayDetail) => void;
  /** IR graphs: the recipes sidecar (commands are stubbed by node in sim). */
  readonly recipes?: string;
  /** COEVO-WEAVE-RECIPE-GRAPH: recorded screen brains for `computer-use.run@1` nodes — each edge Play replays them (dry-run · input 0). */
  readonly screenRecordings?: readonly ScreenRecording[];
  readonly requireStandIns?: boolean;
}): Promise<EdgeReport> {
  const policy = input.policy ?? loadWeavePlayPolicy();
  const scenarios = generateEdgeScenarios(input.yaml, input.set, { count: input.count, seed: input.seed, policy });
  const graphId = loadPlayGraph(input.yaml).graphId;
  const batch = input.batch ?? `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const rows: EdgeRow[] = [];
  for (const [i, scenario] of scenarios.entries()) {
    const playId = `edge-${graphId}-${input.seed}-${batch}-${i + 1}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 128);
    let out: Awaited<ReturnType<typeof playWeave>>;
    try {
      out = await playWeave({ yaml: input.yaml, root: input.root, setOverride: scenario.set, playId, policy, by: 'edge-gen', ...(input.recipes !== undefined ? { recipes: input.recipes } : {}),
        ...(input.screenRecordings ? { screenRecordings: input.screenRecordings } : {}),
        ...(input.requireStandIns !== undefined ? { requireStandIns: input.requireStandIns } : {}) });
    } catch (error) {
      out = { ok: false, error: `play-threw: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (!out.ok) {
      recordEdgeFailure(input.root, { playId, graphId, error: out.error, ...(out.lines ? { lines: out.lines } : {}) });
      rows.push({ id: scenario.id, seed: scenario.seed, axis: scenario.axis, target: scenario.target, status: 'failed',
        invariants: { settled: false, visitsWithinCap: true, effectsOnce: true }, pass: false, playId, error: out.error });
      continue;
    }
    input.onPlayed?.(scenario, out.detail);
    const invariants = judgeEdgeInvariants(out.play.status, out.detail);
    rows.push({ id: scenario.id, seed: scenario.seed, axis: scenario.axis, target: scenario.target, status: out.play.status,
      invariants, pass: invariants.settled && invariants.visitsWithinCap && invariants.effectsOnce, playId });
  }
  const passed = rows.filter(r => r.pass).length;
  const completed = rows.filter(r => r.pass && r.status === 'done').length;
  const document = parseYaml(input.yaml) as { nodes?: Array<{ id?: string; with?: { step?: { verb?: string; role?: string; name?: string }; approval?: string; goal?: string } }> };
  const repairs = rows.filter(r => !r.pass || r.status !== 'done').map(r => {
    const index = document.nodes?.findIndex(node => node.id === r.target) ?? -1;
    const node = index >= 0 ? document.nodes![index] : undefined;
    const step = node?.with?.step;
    const words = step?.verb && step.role && step.name ? `${step.verb} ${step.role} «${step.name}»` : node?.with?.approval ?? node?.with?.goal;
    const label = words ? `${r.target} · Step ${index + 1} · ${words}` : r.target;
    return { scenario: r.id, target: r.target, playId: r.playId,
      suggestion: `${label}: ${edgeRepairSuggestion(r.axis)}. Replay this edge after repairing the recipe.` };
  });
  return { count: rows.length, seed: input.seed, passed, rate: rows.length ? passed / rows.length : 0, rows,
    robustness: { completed, total: rows.length, label: `Robustness ${completed}/${rows.length}` }, repairs };
}

/** Suggestions contain only graph references; no recording frames or commands are copied. */
export function edgeRepairSuggestion(axis: EdgeAxis): string {
  switch (axis) {
    case 'node-fail': return 'stop and re-plan the failed step while preserving completed steps';
    case 'node-timeout': return 'wait for the expected screen state and stop if it does not appear';
    case 'flaky-boundary': return 're-observe the screen before retrying the failed step';
    case 'empty-trigger': return 'require the goal inputs before starting';
    case 'clock-skew': return 'check the screen state instead of relying on the wall clock';
  }
}

/** A ledger badge counts invariant passes, including safe stops at a confirmation. */
export async function playLedgerEdges(yaml: string, root: string, screenRecordings: readonly ScreenRecording[], policy: WeavePlayPolicy = loadWeavePlayPolicy()) {
  return runEdgeScenarios({ yaml, root, screenRecordings, policy, count: policy.edges.ledgerCount,
    seed: policy.sim.defaultSeed, set: { name: policy.sim.defaultSet } });
}
