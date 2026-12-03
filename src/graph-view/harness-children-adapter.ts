// GRAPH-VIEW-ADAPTER-HARNESS-CHILDREN (0.4.12 · P1 · 내부 문서 `GRAPH-LOOP-VIEW` §6 ④):
// Projects harness child executions, model-selection decisions, and `llm.call` ledger events
// into canonical `graph.view` events (`src/graph-view/model.ts`) with zero screen-only state.
//
// Shape mirrors `HARNESS_SIM_EVENTS` (src/graph-view/sim-scripts.ts) and the 개정 4/5 detail
// contract (src/graph-view/render.ts · src/graph-view/detail.ts):
//   - Parent loop: `kind: 'harness'`, `lead`, `title`
//   - Child loops: `kind: 'harness-child'`, `parentLoopId` (no `parentNode`), `round`, `ptyId?`,
//     `lead` = active chosen model, pre-queued stages `plan -> impl -> test -> pr`
//   - Model selection: `decision.made` (`route: 'code' | 'model' | 'human'`) + child model/worker attribution
//   - `llm.call`: `worker.changed` carrying `model`, `stage`, `lane`, `status` (plus retry tracking on failed -> running)

import type {
  GraphViewCheckpointStatus,
  GraphViewEvent,
  GraphViewLoopStatus,
  GraphViewRoute,
  GraphViewStageStatus,
} from './model.js';

export type HarnessChildStageId = 'plan' | 'impl' | 'test' | 'pr';

export const HARNESS_CHILD_STAGES: readonly HarnessChildStageId[] = ['plan', 'impl', 'test', 'pr'];

const STAGE_ALIASES: Readonly<Record<string, HarnessChildStageId>> = {
  plan: 'plan',
  planning: 'plan',
  spec: 'plan',
  design: 'plan',
  impl: 'impl',
  implement: 'impl',
  implementation: 'impl',
  code: 'impl',
  edit: 'impl',
  test: 'test',
  testing: 'test',
  verify: 'test',
  pregate: 'test',
  gate: 'test',
  pr: 'pr',
  push: 'pr',
  review: 'pr',
  land: 'pr',
};

const STAGE_NEXT: Readonly<Record<HarnessChildStageId, HarnessChildStageId | undefined>> = {
  plan: 'impl',
  impl: 'test',
  test: 'pr',
  pr: undefined,
};

export function normalizeHarnessChildStage(raw?: string): HarnessChildStageId | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase().replace(/[_\s]+/g, '-');
  if (key in STAGE_ALIASES) return STAGE_ALIASES[key]!;
  for (const [alias, stage] of Object.entries(STAGE_ALIASES)) {
    if (key.startsWith(`${alias}-`) || key.startsWith(`${alias}:`)) return stage;
  }
  return null;
}

export type HarnessChildObservation =
  | {
      readonly kind: 'harness.started';
      readonly harnessId: string;
      readonly at: number;
      readonly lead?: string;
      readonly title?: string;
    }
  | {
      readonly kind: 'harness.ended';
      readonly harnessId: string;
      readonly at: number;
      readonly status: Exclude<GraphViewLoopStatus, 'running'>;
    }
  | {
      readonly kind: 'child.started';
      readonly harnessId: string;
      readonly childId: string;
      readonly title: string;
      readonly at: number;
      readonly model?: string;
      readonly provider?: string;
      readonly round?: number;
      readonly ptyId?: string;
      readonly stage?: string;
    }
  | {
      readonly kind: 'child.stage';
      readonly harnessId: string;
      readonly childId: string;
      readonly stage: string;
      readonly status: GraphViewStageStatus;
      readonly at: number;
      readonly progress?: number;
    }
  | {
      readonly kind: 'child.ended';
      readonly harnessId: string;
      readonly childId: string;
      readonly status: Exclude<GraphViewLoopStatus, 'running'>;
      readonly at: number;
    }
  | {
      readonly kind: 'model.selected';
      readonly harnessId: string;
      readonly childId?: string;
      readonly at: number;
      readonly provider?: string;
      readonly model: string;
      readonly reason?: string;
      readonly route?: GraphViewRoute;
      readonly confidence?: number;
    }
  | {
      readonly kind: 'llm.call';
      readonly harnessId: string;
      readonly childId?: string;
      readonly callId: string;
      readonly at: number;
      readonly status: GraphViewStageStatus;
      readonly model?: string;
      readonly provider?: string;
      readonly stage?: string;
      readonly progress?: number;
    }
  | {
      readonly kind: 'child.checkpoint';
      readonly harnessId: string;
      readonly childId: string;
      readonly checkpoint: string;
      readonly status: GraphViewCheckpointStatus;
      readonly at: number;
      readonly actor?: string;
      readonly summary?: string;
    };

/** Loose raw row compatible with `eln logs` / `debug.log` JSONL records. */
export interface HarnessLedgerLogRow {
  readonly ts?: string | number;
  readonly at?: number;
  readonly category?: string;
  readonly event?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface HarnessChildrenAdapterOptions {
  readonly defaultHarnessId?: string;
  readonly defaultLead?: string;
  readonly defaultTitle?: string;
}

export interface HarnessChildrenGraphViewAdapter {
  observe(obs: HarnessChildObservation): GraphViewEvent[];
  observeLogRow(row: HarnessLedgerLogRow): GraphViewEvent[];
  settle(atMs: number): GraphViewEvent[];
  readonly events: readonly GraphViewEvent[];
}

interface ChildTrack {
  readonly harnessId: string;
  readonly childId: string;
  readonly title: string;
  readonly loopId: string;
  round: number;
  lead: string;
  ptyId?: string;
  ended: boolean;
  hasFailedStage: boolean;
  currentStage: HarnessChildStageId;
  stages: Map<HarnessChildStageId, GraphViewStageStatus>;
}

interface HarnessTrack {
  readonly harnessId: string;
  readonly lead: string;
  readonly title?: string;
  ended: boolean;
  readonly childRounds: Map<string, number>;
  readonly children: Map<string, ChildTrack>;
}

function formatModelLabel(provider?: string, model?: string): string {
  const m = model?.trim();
  const p = provider?.trim();
  if (m && p && !m.includes('/')) return `${p}/${m}`;
  if (m) return m;
  if (p) return p;
  return 'harness-child';
}

function parseTimestampMs(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function stringField(obj: Readonly<Record<string, unknown>> | undefined, ...keys: string[]): string | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function numberField(obj: Readonly<Record<string, unknown>> | undefined, ...keys: string[]): number | undefined {
  if (!obj) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function mapStageStatus(raw: string | undefined): GraphViewStageStatus {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'done':
    case 'ok':
    case 'passed':
    case 'completed':
    case 'success':
      return 'done';
    case 'failed':
    case 'fail':
    case 'error':
    case 'red':
      return 'failed';
    case 'skipped':
    case 'skip':
      return 'skipped';
    case 'queued':
    case 'pending':
      return 'queued';
    default:
      return 'running';
  }
}

function mapEndStatus(raw: string | undefined): Exclude<GraphViewLoopStatus, 'running'> {
  switch ((raw ?? '').trim().toLowerCase()) {
    case 'done':
    case 'ok':
    case 'passed':
    case 'completed':
    case 'success':
      return 'done';
    case 'cancelled':
    case 'canceled':
    case 'aborted':
    case 'stopped':
      return 'cancelled';
    default:
      return 'failed';
  }
}

function mapRoute(raw: string | undefined): GraphViewRoute {
  const normalized = (raw ?? '').trim().toLowerCase();
  if (normalized === 'model' || normalized === 'human' || normalized === 'code') return normalized;
  return 'code';
}

export function createHarnessChildrenGraphViewAdapter(
  options: HarnessChildrenAdapterOptions = {},
): HarnessChildrenGraphViewAdapter {
  const defaultHarnessId = options.defaultHarnessId ?? 'harness';
  const defaultLead = options.defaultLead ?? 'OP';
  const events: GraphViewEvent[] = [];
  const harnesses = new Map<string, HarnessTrack>();
  const childIndex = new Map<string, ChildTrack>();

  const push = (next: GraphViewEvent[]): GraphViewEvent[] => {
    events.push(...next);
    return next;
  };

  function ensureHarness(
    harnessId: string,
    at: number,
    out: GraphViewEvent[],
    meta: { lead?: string; title?: string } = {},
  ): HarnessTrack {
    let track = harnesses.get(harnessId);
    if (!track) {
      const lead = meta.lead ?? defaultLead;
      const title = meta.title ?? options.defaultTitle;
      track = {
        harnessId,
        lead,
        ...(title ? { title } : {}),
        ended: false,
        childRounds: new Map(),
        children: new Map(),
      };
      harnesses.set(harnessId, track);
      out.push({
        type: 'loop.started',
        loopId: harnessId,
        at,
        kind: 'harness',
        lead,
        ...(title ? { title } : {}),
      });
    }
    return track;
  }

  function startChild(
    harness: HarnessTrack,
    obs: Extract<HarnessChildObservation, { kind: 'child.started' }>,
    out: GraphViewEvent[],
  ): ChildTrack {
    const existing = harness.children.get(obs.childId);
    if (existing && !existing.ended && (obs.round === undefined || obs.round === existing.round)) {
      return existing;
    }

    const prevTitleRound = harness.childRounds.get(obs.title) ?? 0;
    const round = obs.round ?? (existing ? existing.round + 1 : prevTitleRound + 1);
    harness.childRounds.set(obs.title, Math.max(prevTitleRound, round));

    if (existing && !existing.ended) {
      existing.ended = true;
      out.push({ type: 'loop.ended', loopId: existing.loopId, at: obs.at, status: 'failed' });
    }

    const loopId = round > 1 ? `${obs.childId}:r${round}` : obs.childId;
    const lead = formatModelLabel(obs.provider, obs.model);
    const stages = new Map<HarnessChildStageId, GraphViewStageStatus>();
    for (const s of HARNESS_CHILD_STAGES) stages.set(s, 'queued');

    const child: ChildTrack = {
      harnessId: harness.harnessId,
      childId: obs.childId,
      title: obs.title,
      loopId,
      round,
      lead,
      ...(obs.ptyId ? { ptyId: obs.ptyId } : {}),
      ended: false,
      hasFailedStage: false,
      currentStage: normalizeHarnessChildStage(obs.stage) ?? 'plan',
      stages,
    };
    harness.children.set(obs.childId, child);
    childIndex.set(`${harness.harnessId}::${obs.childId}`, child);

    out.push({
      type: 'loop.started',
      loopId: child.loopId,
      at: obs.at,
      kind: 'harness-child',
      lead: child.lead,
      title: child.title,
      parentLoopId: harness.harnessId,
      round: child.round,
      ...(child.ptyId ? { ptyId: child.ptyId } : {}),
    });

    for (const stage of HARNESS_CHILD_STAGES) {
      out.push({
        type: 'stage.changed',
        loopId: child.loopId,
        at: obs.at,
        stage,
        status: 'queued',
      });
    }

    const initialStage = normalizeHarnessChildStage(obs.stage);
    if (initialStage) {
      child.stages.set(initialStage, 'running');
      child.currentStage = initialStage;
      out.push({
        type: 'stage.changed',
        loopId: child.loopId,
        at: obs.at,
        stage: initialStage,
        status: 'running',
      });
    }

    return child;
  }

  function resolveChild(harnessId: string, childId: string): ChildTrack | undefined {
    return childIndex.get(`${harnessId}::${childId}`);
  }

  function observe(obs: HarnessChildObservation): GraphViewEvent[] {
    const out: GraphViewEvent[] = [];
    switch (obs.kind) {
      case 'harness.started': {
        ensureHarness(obs.harnessId, obs.at, out, { lead: obs.lead, title: obs.title });
        return push(out);
      }
      case 'harness.ended': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        if (!harness.ended) {
          harness.ended = true;
          out.push({ type: 'loop.ended', loopId: harness.harnessId, at: obs.at, status: obs.status });
        }
        return push(out);
      }
      case 'child.started': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        startChild(harness, obs, out);
        return push(out);
      }
      case 'child.stage': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        const child =
          resolveChild(harness.harnessId, obs.childId)
          ?? startChild(harness, {
            kind: 'child.started',
            harnessId: harness.harnessId,
            childId: obs.childId,
            title: obs.childId,
            at: obs.at,
          }, out);
        if (child.ended) return push(out);

        const stage = normalizeHarnessChildStage(obs.stage) ?? child.currentStage;
        // Mark any strictly earlier queued/running stages done when advancing forward cleanly.
        if (obs.status === 'running' || obs.status === 'done') {
          for (const candidate of HARNESS_CHILD_STAGES) {
            if (candidate === stage) break;
            const prev = child.stages.get(candidate);
            if (prev === 'running') {
              child.stages.set(candidate, 'done');
              out.push({ type: 'stage.changed', loopId: child.loopId, at: obs.at, stage: candidate, status: 'done' });
            }
          }
        }
        child.stages.set(stage, obs.status);
        child.currentStage = stage;
        if (obs.status === 'failed') child.hasFailedStage = true;
        else if (obs.status === 'done' && !STAGE_NEXT[stage]) child.hasFailedStage = false;

        out.push({
          type: 'stage.changed',
          loopId: child.loopId,
          at: obs.at,
          stage,
          status: obs.status,
          ...(obs.progress !== undefined ? { progress: obs.progress } : {}),
        });
        return push(out);
      }
      case 'child.ended': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        const child = resolveChild(harness.harnessId, obs.childId);
        if (child && !child.ended) {
          child.ended = true;
          out.push({ type: 'loop.ended', loopId: child.loopId, at: obs.at, status: obs.status });
        }
        return push(out);
      }
      case 'model.selected': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        const targetChild = obs.childId ? resolveChild(harness.harnessId, obs.childId) : undefined;
        const targetLoopId = targetChild ? targetChild.loopId : harness.harnessId;
        const chosenModel = formatModelLabel(obs.provider, obs.model);
        if (targetChild) targetChild.lead = chosenModel;
        out.push({
          type: 'decision.made',
          loopId: targetLoopId,
          at: obs.at,
          question: obs.reason ? `model select (${obs.reason})` : 'model select',
          choice: chosenModel,
          ...(obs.confidence !== undefined ? { confidence: obs.confidence } : {}),
          route: obs.route ?? 'code',
        });
        return push(out);
      }
      case 'llm.call': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        const targetChild = obs.childId ? resolveChild(harness.harnessId, obs.childId) : undefined;
        const targetLoopId = targetChild ? targetChild.loopId : harness.harnessId;
        const stage = normalizeHarnessChildStage(obs.stage) ?? targetChild?.currentStage ?? 'impl';
        const joinTo = STAGE_NEXT[stage];
        const modelLabel = obs.model || obs.provider ? formatModelLabel(obs.provider, obs.model) : targetChild?.lead;
        out.push({
          type: 'worker.changed',
          loopId: targetLoopId,
          at: obs.at,
          worker: obs.callId,
          ...(modelLabel ? { model: modelLabel } : {}),
          stage,
          lane: `llm:${obs.callId}`,
          ...(joinTo ? { joinTo } : {}),
          status: obs.status,
          ...(obs.progress !== undefined ? { progress: obs.progress } : {}),
        });
        return push(out);
      }
      case 'child.checkpoint': {
        const harness = ensureHarness(obs.harnessId, obs.at, out);
        const child = resolveChild(harness.harnessId, obs.childId);
        const targetLoopId = child ? child.loopId : harness.harnessId;
        out.push({
          type: 'checkpoint.changed',
          loopId: targetLoopId,
          at: obs.at,
          checkpoint: obs.checkpoint,
          status: obs.status,
          ...(obs.actor ? { actor: obs.actor } : {}),
          ...(obs.summary ? { summary: obs.summary } : {}),
        });
        return push(out);
      }
    }
  }

  function observeLogRow(row: HarnessLedgerLogRow): GraphViewEvent[] {
    const category = (row.category ?? '').trim().toLowerCase();
    const eventName = (row.event ?? '').trim().toLowerCase();
    const data = row.data;
    const at = row.at ?? parseTimestampMs(row.ts);
    const harnessId = stringField(data, 'harnessId', 'parentLoopId', 'runId') ?? defaultHarnessId;
    const childId = stringField(data, 'childId', 'childLoopId', 'seat', 'taskId', 'launchId');

    if (category === 'llm.call' || eventName === 'llm.call' || eventName.startsWith('llm.call.')) {
      const callId = stringField(data, 'callId', 'requestId', 'turnId', 'id') ?? `call-${at}`;
      const statusRaw =
        stringField(data, 'status')
        ?? (eventName.endsWith('.end') || eventName.endsWith('.done') || eventName.endsWith('.ok')
          ? 'done'
          : eventName.endsWith('.error') || eventName.endsWith('.fail') || eventName.endsWith('.failed')
            ? 'failed'
            : 'running');
      return observe({
        kind: 'llm.call',
        harnessId,
        ...(childId ? { childId } : {}),
        callId,
        at,
        status: mapStageStatus(statusRaw),
        provider: stringField(data, 'provider'),
        model: stringField(data, 'model', 'resolvedModel'),
        stage: stringField(data, 'stage', 'phase'),
        progress: numberField(data, 'progress'),
      });
    }

    if (
      category === 'model.select'
      || eventName === 'model-select'
      || eventName === 'model.selected'
      || eventName === 'model.select'
    ) {
      const model = stringField(data, 'model', 'selectedModel', 'choice');
      if (!model) return [];
      return observe({
        kind: 'model.selected',
        harnessId,
        ...(childId ? { childId } : {}),
        at,
        provider: stringField(data, 'provider'),
        model,
        reason: stringField(data, 'reason', 'tier', 'role'),
        route: mapRoute(stringField(data, 'route')),
        confidence: numberField(data, 'confidence'),
      });
    }

    if (category.startsWith('harness')) {
      if (eventName === 'harness.started' || eventName === 'run.started') {
        return observe({
          kind: 'harness.started',
          harnessId,
          at,
          lead: stringField(data, 'lead', 'seat'),
          title: stringField(data, 'title', 'goal'),
        });
      }
      if (eventName === 'harness.ended' || eventName === 'run.ended') {
        return observe({
          kind: 'harness.ended',
          harnessId,
          at,
          status: mapEndStatus(stringField(data, 'status')),
        });
      }
      if (
        (eventName === 'child.started' || eventName === 'child-spawn' || eventName === 'detached-spawn')
        && childId
      ) {
        return observe({
          kind: 'child.started',
          harnessId,
          childId,
          title: stringField(data, 'title', 'cell', 'task') ?? childId,
          at,
          provider: stringField(data, 'provider', 'childLlmProvider'),
          model: stringField(data, 'model', 'childLlmModel'),
          round: numberField(data, 'round', 'attempt'),
          ptyId: stringField(data, 'ptyId', 'surfaceId'),
          stage: stringField(data, 'stage', 'phase'),
        });
      }
      if ((eventName === 'child.stage' || eventName === 'stage.changed') && childId) {
        const stage = stringField(data, 'stage', 'phase');
        if (!stage) return [];
        return observe({
          kind: 'child.stage',
          harnessId,
          childId,
          stage,
          status: mapStageStatus(stringField(data, 'status')),
          at,
          progress: numberField(data, 'progress'),
        });
      }
      if ((eventName === 'child.ended' || eventName === 'child-exit') && childId) {
        return observe({
          kind: 'child.ended',
          harnessId,
          childId,
          status: mapEndStatus(stringField(data, 'status')),
          at,
        });
      }
    }

    return [];
  }

  function settle(atMs: number): GraphViewEvent[] {
    const out: GraphViewEvent[] = [];
    for (const harness of harnesses.values()) {
      let anyFailed = false;
      let anyIncomplete = false;
      for (const child of harness.children.values()) {
        if (!child.ended) {
          child.ended = true;
          const allDone = HARNESS_CHILD_STAGES.every((s) => child.stages.get(s) === 'done');
          const childStatus: Exclude<GraphViewLoopStatus, 'running'> =
            child.hasFailedStage ? 'failed' : allDone ? 'done' : 'cancelled';
          out.push({ type: 'loop.ended', loopId: child.loopId, at: atMs, status: childStatus });
          if (childStatus === 'failed') anyFailed = true;
          else if (childStatus !== 'done') anyIncomplete = true;
        } else if (child.hasFailedStage) {
          // Only mark harness failed if no later round of the same title succeeded.
          const latestRound = harness.childRounds.get(child.title) ?? child.round;
          if (child.round >= latestRound) anyFailed = true;
        }
      }
      if (!harness.ended) {
        harness.ended = true;
        const status: Exclude<GraphViewLoopStatus, 'running'> =
          anyFailed ? 'failed' : anyIncomplete ? 'cancelled' : 'done';
        out.push({ type: 'loop.ended', loopId: harness.harnessId, at: atMs, status });
      }
    }
    return push(out);
  }

  return {
    events,
    observe,
    observeLogRow,
    settle,
  };
}

/** Pure helper: fold a batch of structured harness child observations into canonical `graph.view` events. */
export function projectHarnessChildrenObservations(
  observations: readonly HarnessChildObservation[],
  options: HarnessChildrenAdapterOptions = {},
): GraphViewEvent[] {
  const adapter = createHarnessChildrenGraphViewAdapter(options);
  for (const obs of observations) adapter.observe(obs);
  return [...adapter.events];
}

/** Pure helper: fold raw `eln logs` / `debug.log` ledger rows (`harness.*`, `model.select`, `llm.call`) into `graph.view` events. */
export function projectHarnessLedgerLogRows(
  rows: readonly HarnessLedgerLogRow[],
  options: HarnessChildrenAdapterOptions = {},
): GraphViewEvent[] {
  const adapter = createHarnessChildrenGraphViewAdapter(options);
  for (const row of rows) adapter.observeLogRow(row);
  return [...adapter.events];
}
