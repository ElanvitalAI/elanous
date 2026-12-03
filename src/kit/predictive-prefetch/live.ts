// PREDICTIVE-PREFETCH live persistent wiring (0.4.7 P1 · OP/claude):
// Persists domain-isolated ('work' and 'land') snapshots in a single atomic <stateRoot>/predictive-prefetch/state.json
// protected by cross-process file locking (eliminating split-file drift while keeping work-pull and finisher KPIs isolated).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import type { BoardCell } from '../../steward/space/work-next.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { extractDataPointer } from '../cell-data-pointer/index.js';
import { liveRecipeReachLine } from '../recipe-book/live.js';
import {
  createPredictivePrefetchEngine,
  defaultPredictivePrefetchPolicyPath,
  loadPredictivePrefetchPolicy,
  type CellCandidate,
  type ClaimEvaluation,
  type PredictivePrefetchKpi,
  type PrefetchBundle,
  type PrefetchEngineSnapshot,
  type PrepareResult,
} from './index.js';

export type PrefetchScope = 'work' | 'land';

interface UnifiedPrefetchFile {
  readonly schema: 2;
  readonly work: PrefetchEngineSnapshot;
  readonly land: PrefetchEngineSnapshot;
}

export function prefetchStatePath(stateRoot = elanousStateRoot(), _scope: PrefetchScope = 'work'): string {
  return join(resolve(stateRoot), 'predictive-prefetch', 'state.json');
}

export function prefetchEventsPath(stateRoot = elanousStateRoot()): string {
  return join(resolve(stateRoot), 'predictive-prefetch', 'events.jsonl');
}

function prefetchLockPath(stateRoot: string): string {
  return join(resolve(stateRoot), 'predictive-prefetch', 'state.lock');
}

function prSeatKey(prNumber: number): string {
  return `PR-${prNumber}`;
}

function emptySnapshot(): PrefetchEngineSnapshot {
  return {
    schema: 1,
    seq: 0,
    preparedCount: 0,
    hits: 0,
    misses: 0,
    discardedCount: 0,
    totalSavedLatencyMs: 0,
    mispredictCostUsd: 0,
    bundlesBySeat: {},
  };
}

function normalizeSnapshot(raw: Partial<PrefetchEngineSnapshot> | undefined): PrefetchEngineSnapshot {
  if (!raw || typeof raw !== 'object') return emptySnapshot();
  return {
    schema: 1,
    seq: Number(raw.seq ?? 0),
    preparedCount: Number(raw.preparedCount ?? 0),
    hits: Number(raw.hits ?? 0),
    misses: Number(raw.misses ?? 0),
    discardedCount: Number(raw.discardedCount ?? 0),
    totalSavedLatencyMs: Number(raw.totalSavedLatencyMs ?? 0),
    mispredictCostUsd: Number(raw.mispredictCostUsd ?? 0),
    ...(typeof raw.windowStartedAtMs === 'number' ? { windowStartedAtMs: raw.windowStartedAtMs } : {}),
    bundlesBySeat: raw.bundlesBySeat && typeof raw.bundlesBySeat === 'object' ? raw.bundlesBySeat : {},
  };
}

function landBundleSeat(seat: string, bundle: PrefetchBundle): string | null {
  const isLandKey = seat === 'LAND-GRAPH' || /^PR-\d+$/.test(seat);
  if (!isLandKey && bundle.stage !== 'speculative_pregate') return null;
  const prMatch = /^pr:(\d+)@/.exec(bundle.predictedCellId);
  return prMatch ? prSeatKey(Number(prMatch[1])) : seat;
}

function loadUnifiedFile(stateRoot: string): UnifiedPrefetchFile {
  const path = prefetchStatePath(stateRoot);
  if (!existsSync(path)) return { schema: 2, work: emptySnapshot(), land: emptySnapshot() };
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<UnifiedPrefetchFile> & Partial<PrefetchEngineSnapshot>;
    if (raw.schema === 2) {
      return {
        schema: 2,
        work: normalizeSnapshot(raw.work),
        land: normalizeSnapshot(raw.land),
      };
    }
    if (raw.schema === 1) {
      const legacy = normalizeSnapshot(raw);
      const workBundles: Record<string, PrefetchBundle[]> = {};
      const landBundles: Record<string, PrefetchBundle[]> = {};
      let movedLandBundles = 0;
      for (const [seat, list] of Object.entries(legacy.bundlesBySeat)) {
        for (const b of list) {
          const mappedLandSeat = landBundleSeat(seat, b);
          if (mappedLandSeat) {
            movedLandBundles += 1;
            (landBundles[mappedLandSeat] ??= []).push({ ...b, handSeat: mappedLandSeat });
          } else {
            (workBundles[seat] ??= []).push(b);
          }
        }
      }
      return {
        schema: 2,
        work: { ...legacy, bundlesBySeat: workBundles },
        land: {
          ...emptySnapshot(),
          seq: movedLandBundles,
          preparedCount: movedLandBundles,
          bundlesBySeat: landBundles,
        },
      };
    }
    return { schema: 2, work: emptySnapshot(), land: emptySnapshot() };
  } catch {
    return { schema: 2, work: emptySnapshot(), land: emptySnapshot() };
  }
}

function saveUnifiedFile(stateRoot: string, file: UnifiedPrefetchFile): void {
  const path = prefetchStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

function appendPrefetchEvent(stateRoot: string, eventsPathOverride: string | undefined, event: Record<string, unknown>): void {
  try {
    const path = eventsPathOverride ?? prefetchEventsPath(stateRoot);
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(event)}\n`, 'utf8');
  } catch { /* telemetry never blocks work or landing */ }
}

function withPrefetchEngine<T>(
  stateRoot: string,
  scope: PrefetchScope,
  opts: { readonly nowMs?: number; readonly policyPath?: string; readonly persist?: boolean },
  fn: (engine: ReturnType<typeof createPredictivePrefetchEngine>, policy: ReturnType<typeof loadPredictivePrefetchPolicy>) => T,
): T {
  const path = prefetchStatePath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(prefetchLockPath(stateRoot), () => {
    const policy = loadPredictivePrefetchPolicy(opts.policyPath ?? defaultPredictivePrefetchPolicyPath());
    const unified = loadUnifiedFile(stateRoot);
    const { nowMs } = opts;
    const engine = createPredictivePrefetchEngine({
      policy,
      ...(nowMs !== undefined ? { now: () => nowMs } : {}),
      initialState: unified[scope],
    });
    const out = fn(engine, policy);
    if (opts.persist !== false) {
      saveUnifiedFile(stateRoot, {
        ...unified,
        [scope]: engine.snapshot(),
      });
    }
    return out;
  });
}

function priorityOf(raw: unknown): 'P0' | 'P1' | 'P2' {
  const s = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (s === 'P0' || s === 'P1' || s === 'P2') return s;
  return 'P1';
}

export function boardCellsToPrefetchCandidates(cells: readonly BoardCell[], release: string): CellCandidate[] {
  return cells.map((c) => {
    const status = String(c.status ?? '').trim().toLowerCase();
    const ready = !status || status === 'yellow' || status === 'red' || status === 'open';
    const pointer = extractDataPointer({
      id: c.id,
      ...(c.title ? { title: c.title } : {}),
      ...(c.body ? { body: c.body } : {}),
      ...(c.refs ? { refs: c.refs } : {}),
      ...(c.doneCriterion ? { doneCriterion: c.doneCriterion } : {}),
      ...(c.status ? { status: c.status } : {}),
    });
    const refs = [
      `cell:${c.id}`,
      ...pointer.paths.map((p) => `pointer:${p}`),
    ];
    return {
      id: c.id,
      priority: priorityOf((c as { priority?: unknown }).priority),
      release,
      ...(typeof c.owner === 'string' && c.owner.trim() ? { owner: c.owner.trim() } : {}),
      ready,
      ...(typeof c.doneCriterion === 'string' && c.doneCriterion.trim()
        ? { doneCriterion: c.doneCriterion.trim() }
        : c.title ? { doneCriterion: c.title } : {}),
      refs,
      ...(c.title ? { briefCard: `[${priorityOf((c as { priority?: unknown }).priority)}] ${c.id} (${release}): ${c.title.slice(0, 120)}` } : {}),
    };
  });
}

export function prepareSpeculativeRecallHints(input: {
  readonly cellId: string;
  readonly text?: string;
  readonly recipeDir?: string;
  readonly refs?: readonly string[];
}): string[] {
  const hints: string[] = [];
  for (const r of input.refs ?? []) {
    if (r.startsWith('pointer:')) hints.push(r);
  }
  try {
    const line = liveRecipeReachLine({
      text: input.text ?? input.cellId,
      door: false,
      ...(input.recipeDir ? { dir: input.recipeDir } : {}),
    });
    if (line.trim()) hints.push(line.trim());
  } catch { /* recall hints never block prefetch or claim */ }
  return [...new Set(hints)];
}

export function hasLiveWorkBundle(stateRoot = elanousStateRoot(), handSeat: string, nowMs = Date.now()): boolean {
  const snap = loadUnifiedFile(stateRoot).work;
  const seat = handSeat.trim().toUpperCase();
  return (snap.bundlesBySeat[seat] ?? []).some((b) => b.state === 'prepared' && nowMs < b.expiresAtMs);
}

export function readPrefetchKpi(
  stateRoot = elanousStateRoot(),
  scope: PrefetchScope = 'work',
  policyPath?: string,
  nowMs?: number,
): PredictivePrefetchKpi {
  const policy = loadPredictivePrefetchPolicy(policyPath ?? defaultPredictivePrefetchPolicyPath());
  const initialState = loadUnifiedFile(stateRoot)[scope];
  return createPredictivePrefetchEngine({
    policy,
    ...(nowMs !== undefined ? { now: () => nowMs } : {}),
    initialState,
  }).kpi();
}

export function consumeOrPrepareWorkPrefetchLive(input: {
  readonly stateRoot?: string;
  readonly handSeat: string;
  readonly chosenCellId: string;
  readonly coldStartLatencyMs?: number;
  readonly candidates: readonly CellCandidate[];
  readonly preferredOwner?: string;
  readonly recipeDir?: string;
  readonly eventsPath?: string;
  readonly nowMs?: number;
  readonly policyPath?: string;
}): {
  readonly evaluation: ClaimEvaluation;
  readonly consumedBundle: PrefetchBundle | null;
  readonly nextPrepared: PrepareResult;
  readonly kpi: PredictivePrefetchKpi;
} {
  const stateRoot = input.stateRoot ?? elanousStateRoot();
  const seat = input.handSeat.trim().toUpperCase();
  const nowMs = input.nowMs ?? Date.now();

  const result = withPrefetchEngine(stateRoot, 'work', { nowMs: input.nowMs, policyPath: input.policyPath }, (engine, policy) => {
    const preSnap = engine.snapshot();
    const prevBundle = (preSnap.bundlesBySeat[seat] ?? []).find((b) => b.predictedCellId === input.chosenCellId && b.state === 'prepared') ?? null;

    const evaluation = engine.claimCell({
      handSeat: seat,
      chosenCellId: input.chosenCellId,
      coldStartLatencyMs: Math.max(0, input.coldStartLatencyMs ?? policy.stages.next_cell_bundle.savedStartLatencyMs),
    });

    const nextPrepared = engine.prepareForHand({
      handSeat: seat,
      candidates: input.candidates,
      excludeIds: [input.chosenCellId],
      stage: 'next_cell_bundle',
      ...(input.preferredOwner ? { preferredOwner: input.preferredOwner } : {}),
      buildRecallHints: (predicted) => prepareSpeculativeRecallHints({
        cellId: predicted.id,
        text: `${predicted.id} ${predicted.doneCriterion ?? ''}`,
        refs: predicted.refs,
        ...(input.recipeDir ? { recipeDir: input.recipeDir } : {}),
      }),
    });

    return {
      evaluation,
      consumedBundle: evaluation.outcome === 'hit' ? prevBundle : null,
      nextPrepared,
      kpi: engine.kpi(),
    };
  });

  if (result.evaluation.outcome !== 'cold') {
    appendPrefetchEvent(stateRoot, input.eventsPath, {
      at: new Date(nowMs).toISOString(),
      scope: 'work',
      seat,
      chosenCellId: input.chosenCellId,
      outcome: result.evaluation.outcome,
      predictedCellId: result.evaluation.predictedCellId ?? null,
      savedLatencyMs: result.evaluation.savedLatencyMs,
      wastedCostUsd: result.evaluation.wastedCostUsd,
      hitRate: result.kpi.hitRate,
    });
  }

  return result;
}

export function preparePrefetchOnWorkEndedLive(input: {
  readonly stateRoot?: string;
  readonly handSeat: string;
  readonly endedCellId: string;
  readonly candidates: readonly CellCandidate[];
  readonly preferredOwner?: string;
  readonly recipeDir?: string;
  readonly nowMs?: number;
  readonly policyPath?: string;
}): { readonly nextPrepared: PrepareResult; readonly kpi: PredictivePrefetchKpi } {
  const stateRoot = input.stateRoot ?? elanousStateRoot();
  const seat = input.handSeat.trim().toUpperCase();
  return withPrefetchEngine(stateRoot, 'work', { nowMs: input.nowMs, policyPath: input.policyPath }, (engine) => {
    const nextPrepared = engine.prepareForHand({
      handSeat: seat,
      candidates: input.candidates,
      excludeIds: [input.endedCellId],
      stage: 'next_cell_bundle',
      ...(input.preferredOwner ? { preferredOwner: input.preferredOwner } : {}),
      buildRecallHints: (predicted) => prepareSpeculativeRecallHints({
        cellId: predicted.id,
        text: `${predicted.id} ${predicted.doneCriterion ?? ''}`,
        refs: predicted.refs,
        ...(input.recipeDir ? { recipeDir: input.recipeDir } : {}),
      }),
    });
    return { nextPrepared, kpi: engine.kpi() };
  });
}

export function cancelSpeculativePregateLive(input: {
  readonly stateRoot?: string;
  readonly prNumber: number;
  readonly head: string;
  readonly nowMs?: number;
  readonly policyPath?: string;
}): boolean {
  const stateRoot = input.stateRoot ?? elanousStateRoot();
  const seat = prSeatKey(input.prNumber);
  const predictedCellId = `pr:${input.prNumber}@${input.head}`;
  return withPrefetchEngine(stateRoot, 'land', { nowMs: input.nowMs, policyPath: input.policyPath }, (engine) => {
    return engine.cancelPreparedBundle({ handSeat: seat, predictedCellId });
  });
}

export function prepareSpeculativePregateLive(input: {
  readonly stateRoot?: string;
  readonly prNumber: number;
  readonly head: string;
  readonly title?: string;
  readonly nowMs?: number;
  readonly policyPath?: string;
}): PrepareResult {
  const stateRoot = input.stateRoot ?? elanousStateRoot();
  const seat = prSeatKey(input.prNumber);
  const id = `pr:${input.prNumber}@${input.head}`;
  return withPrefetchEngine(stateRoot, 'land', { nowMs: input.nowMs, policyPath: input.policyPath }, (engine) => {
    return engine.prepareForHand({
      handSeat: seat,
      stage: 'speculative_pregate',
      candidates: [{
        id,
        priority: 'P1',
        release: 'land',
        ready: true,
        doneCriterion: `pregate --light #${input.prNumber} @${input.head.slice(0, 12)}`,
        refs: [`pr:${input.prNumber}`],
        ...(input.title ? { briefCard: input.title } : {}),
      }],
    });
  });
}

export function settleSpeculativePregateLive(input: {
  readonly stateRoot?: string;
  readonly prNumber: number;
  readonly head: string;
  readonly matched: boolean;
  readonly coldStartLatencyMs?: number;
  readonly nowMs?: number;
  readonly policyPath?: string;
}): ClaimEvaluation {
  const stateRoot = input.stateRoot ?? elanousStateRoot();
  const seat = prSeatKey(input.prNumber);
  const chosenCellId = input.matched
    ? `pr:${input.prNumber}@${input.head}`
    : `discard:${input.prNumber}@${input.head}`;
  return withPrefetchEngine(stateRoot, 'land', { nowMs: input.nowMs, policyPath: input.policyPath }, (engine, policy) => {
    return engine.claimCell({
      handSeat: seat,
      chosenCellId,
      coldStartLatencyMs: input.coldStartLatencyMs ?? policy.stages.speculative_pregate.savedStartLatencyMs,
    });
  });
}
