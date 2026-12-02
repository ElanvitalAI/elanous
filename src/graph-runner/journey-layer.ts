// GRAPH-JOURNEY-LAYER (0.4.12):
// Declarative multi-run journey orchestration layer (graph-of-graphs):
// Unifies multiple graph runs, sessions, human steps, waits (event / timer / approval),
// resumes, and branching/revision history into a single durable SQLite state ledger and timeline view.

import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';

export type JourneyStageKind =
  | 'graph_run'
  | 'human_step'
  | 'wait_event'
  | 'wait_timer'
  | 'wait_approval'
  | 'terminal';

export interface JourneyStageSpec {
  readonly stageId: string;
  readonly label: string;
  readonly kind: JourneyStageKind;
  readonly graphRef?: string;
  readonly waitEventType?: string;
  readonly waitDelayMs?: number;
  readonly approvalPrompt?: string;
  readonly transitions: Readonly<Record<string, string>>;
}

export interface JourneySpec {
  readonly journeyId: string;
  readonly title: string;
  readonly entryStage: string;
  readonly stages: readonly JourneyStageSpec[];
}

export type JourneyInstanceStatus = 'running' | 'waiting' | 'completed' | 'failed';

export interface JourneyInstanceState {
  readonly instanceId: string;
  readonly journeyId: string;
  readonly status: JourneyInstanceStatus;
  readonly currentStage: string;
  readonly waitingKind: 'event' | 'timer' | 'approval' | 'human_step' | null;
  readonly waitingRef: string | null;
  readonly wakeAtMs: number | null;
  readonly revisionCount: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface JourneyTimelineEntry {
  readonly seq: number;
  readonly instanceId: string;
  readonly stageId: string;
  readonly eventKind:
    | 'journey_started'
    | 'graph_run_completed'
    | 'wait_entered'
    | 'wait_resumed'
    | 'branch_taken'
    | 'journey_completed'
    | 'journey_failed';
  readonly runId: string | null;
  readonly sessionId: string | null;
  readonly outcome: string | null;
  readonly fromStage: string | null;
  readonly toStage: string | null;
  readonly actor: string;
  readonly summary: string;
  readonly atMs: number;
}

export interface JourneyTimelineView {
  readonly schemaVersion: 'graph-journey-timeline@1';
  readonly instance: JourneyInstanceState;
  readonly linkedRunIds: readonly string[];
  readonly linkedSessionIds: readonly string[];
  readonly branchHistory: ReadonlyArray<{ readonly fromStage: string; readonly toStage: string; readonly outcome: string; readonly atMs: number }>;
  readonly entries: readonly JourneyTimelineEntry[];
  readonly digestSha256: string;
}

export type JourneyResumeSignal =
  | { readonly kind: 'event'; readonly eventType: string; readonly actor: string; readonly summary: string; readonly nowMs: number }
  | { readonly kind: 'timer'; readonly actor: string; readonly nowMs: number }
  | { readonly kind: 'approval'; readonly decision: 'approved' | 'rejected'; readonly actor: string; readonly summary: string; readonly nowMs: number }
  | { readonly kind: 'human_step'; readonly outcome: string; readonly actor: string; readonly summary: string; readonly nowMs: number };

export interface GraphStageExecResult {
  readonly outcome: string;
  readonly runId: string;
  readonly sessionId?: string;
  readonly summary: string;
}

export function validateJourneySpec(spec: JourneySpec): void {
  if (!spec.journeyId.trim() || !spec.title.trim()) {
    throw new Error('journeyId and title are required');
  }
  if (!spec.stages.length) {
    throw new Error('journey spec must define at least one stage');
  }
  const stageMap = new Map<string, JourneyStageSpec>();
  let terminalCount = 0;
  for (const stage of spec.stages) {
    if (!stage.stageId.trim()) throw new Error('stageId must be non-empty');
    if (stageMap.has(stage.stageId)) throw new Error(`duplicate stageId: ${stage.stageId}`);
    stageMap.set(stage.stageId, stage);
    if (stage.kind === 'terminal') terminalCount++;
    if (stage.kind === 'graph_run' && !stage.graphRef?.trim()) {
      throw new Error(`graph_run stage ${stage.stageId} requires graphRef`);
    }
    if (stage.kind === 'wait_event' && !stage.waitEventType?.trim()) {
      throw new Error(`wait_event stage ${stage.stageId} requires waitEventType`);
    }
    if (stage.kind === 'wait_timer' && (!Number.isFinite(stage.waitDelayMs) || (stage.waitDelayMs ?? 0) <= 0)) {
      throw new Error(`wait_timer stage ${stage.stageId} requires positive waitDelayMs`);
    }
  }
  if (!stageMap.has(spec.entryStage)) {
    throw new Error(`entryStage ${spec.entryStage} does not exist`);
  }
  if (terminalCount === 0) {
    throw new Error('journey spec must include at least one terminal stage');
  }
  for (const stage of spec.stages) {
    for (const target of Object.values(stage.transitions)) {
      if (!stageMap.has(target)) {
        throw new Error(`stage ${stage.stageId} transitions to unknown stage ${target}`);
      }
    }
  }
}

export class JourneyLedger {
  readonly #db: Database;

  constructor(db: Database) {
    this.#db = db;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS graph_journeys (
        instance_id TEXT PRIMARY KEY,
        journey_id TEXT NOT NULL,
        status TEXT NOT NULL,
        current_stage TEXT NOT NULL,
        waiting_kind TEXT,
        waiting_ref TEXT,
        wake_at_ms INTEGER,
        revision_count INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS graph_journey_timeline (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        instance_id TEXT NOT NULL,
        stage_id TEXT NOT NULL,
        event_kind TEXT NOT NULL,
        run_id TEXT,
        session_id TEXT,
        outcome TEXT,
        from_stage TEXT,
        to_stage TEXT,
        actor TEXT NOT NULL,
        summary TEXT NOT NULL,
        at_ms INTEGER NOT NULL
      );
    `);
  }

  #appendEvent(entry: Omit<JourneyTimelineEntry, 'seq'>): void {
    this.#db
      .prepare(
        `INSERT INTO graph_journey_timeline
         (instance_id, stage_id, event_kind, run_id, session_id, outcome, from_stage, to_stage, actor, summary, at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.instanceId,
        entry.stageId,
        entry.eventKind,
        entry.runId,
        entry.sessionId,
        entry.outcome,
        entry.fromStage,
        entry.toStage,
        entry.actor,
        entry.summary,
        entry.atMs,
      );
  }

  getInstance(instanceId: string): JourneyInstanceState | null {
    const row = this.#db
      .prepare(
        `SELECT instance_id, journey_id, status, current_stage, waiting_kind, waiting_ref, wake_at_ms, revision_count, created_at_ms, updated_at_ms
         FROM graph_journeys WHERE instance_id = ?`,
      )
      .get(instanceId) as {
      instance_id: string;
      journey_id: string;
      status: JourneyInstanceStatus;
      current_stage: string;
      waiting_kind: JourneyInstanceState['waitingKind'];
      waiting_ref: string | null;
      wake_at_ms: number | null;
      revision_count: number;
      created_at_ms: number;
      updated_at_ms: number;
    } | null;
    if (!row) return null;
    return {
      instanceId: row.instance_id,
      journeyId: row.journey_id,
      status: row.status,
      currentStage: row.current_stage,
      waitingKind: row.waiting_kind,
      waitingRef: row.waiting_ref,
      wakeAtMs: row.wake_at_ms,
      revisionCount: row.revision_count,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
    };
  }

  startJourney(
    spec: JourneySpec,
    opts: { readonly instanceId: string; readonly actor: string; readonly nowMs: number },
  ): JourneyInstanceState {
    validateJourneySpec(spec);
    if (this.getInstance(opts.instanceId)) {
      throw new Error(`journey instance already exists: ${opts.instanceId}`);
    }
    this.#db
      .prepare(
        `INSERT INTO graph_journeys
         (instance_id, journey_id, status, current_stage, waiting_kind, waiting_ref, wake_at_ms, revision_count, created_at_ms, updated_at_ms)
         VALUES (?, ?, 'running', ?, NULL, NULL, NULL, 0, ?, ?)`,
      )
      .run(opts.instanceId, spec.journeyId, spec.entryStage, opts.nowMs, opts.nowMs);

    this.#appendEvent({
      instanceId: opts.instanceId,
      stageId: spec.entryStage,
      eventKind: 'journey_started',
      runId: null,
      sessionId: null,
      outcome: null,
      fromStage: null,
      toStage: spec.entryStage,
      actor: opts.actor,
      summary: `started journey ${spec.journeyId}`,
      atMs: opts.nowMs,
    });

    return this.getInstance(opts.instanceId)!;
  }

  #transitionTo(
    state: JourneyInstanceState,
    spec: JourneySpec,
    outcome: string,
    actor: string,
    nowMs: number,
  ): JourneyInstanceState {
    const stage = spec.stages.find((s) => s.stageId === state.currentStage);
    if (!stage) throw new Error(`unknown stage: ${state.currentStage}`);
    const nextStageId = stage.transitions[outcome];
    if (!nextStageId) {
      this.#db
        .prepare(
          `UPDATE graph_journeys SET status = 'failed', waiting_kind = NULL, waiting_ref = NULL, wake_at_ms = NULL, updated_at_ms = ? WHERE instance_id = ?`,
        )
        .run(nowMs, state.instanceId);
      this.#appendEvent({
        instanceId: state.instanceId,
        stageId: state.currentStage,
        eventKind: 'journey_failed',
        runId: null,
        sessionId: null,
        outcome,
        fromStage: state.currentStage,
        toStage: null,
        actor,
        summary: `no transition for outcome ${outcome}`,
        atMs: nowMs,
      });
      return this.getInstance(state.instanceId)!;
    }

    const nextStage = spec.stages.find((s) => s.stageId === nextStageId)!;
    const isRevisionBranch = outcome === 'revise' || outcome === 'rejected';
    const nextRevCount = state.revisionCount + (isRevisionBranch ? 1 : 0);
    const nextStatus: JourneyInstanceStatus = nextStage.kind === 'terminal' ? 'completed' : 'running';

    this.#db
      .prepare(
        `UPDATE graph_journeys
         SET status = ?, current_stage = ?, waiting_kind = NULL, waiting_ref = NULL, wake_at_ms = NULL, revision_count = ?, updated_at_ms = ?
         WHERE instance_id = ?`,
      )
      .run(nextStatus, nextStageId, nextRevCount, nowMs, state.instanceId);

    this.#appendEvent({
      instanceId: state.instanceId,
      stageId: nextStageId,
      eventKind: 'branch_taken',
      runId: null,
      sessionId: null,
      outcome,
      fromStage: state.currentStage,
      toStage: nextStageId,
      actor,
      summary: `${state.currentStage} --(${outcome})--> ${nextStageId}`,
      atMs: nowMs,
    });

    if (nextStage.kind === 'terminal') {
      this.#appendEvent({
        instanceId: state.instanceId,
        stageId: nextStageId,
        eventKind: 'journey_completed',
        runId: null,
        sessionId: null,
        outcome,
        fromStage: state.currentStage,
        toStage: nextStageId,
        actor,
        summary: `reached terminal stage ${nextStageId}`,
        atMs: nowMs,
      });
    }

    return this.getInstance(state.instanceId)!;
  }

  async stepJourney(
    instanceId: string,
    spec: JourneySpec,
    opts: {
      readonly runGraphStage: (stage: JourneyStageSpec, state: JourneyInstanceState) => Promise<GraphStageExecResult> | GraphStageExecResult;
      readonly actor: string;
      readonly nowMs: number;
    },
  ): Promise<JourneyInstanceState> {
    const state = this.getInstance(instanceId);
    if (!state) throw new Error(`journey instance not found: ${instanceId}`);
    if (state.status !== 'running') return state;

    const stage = spec.stages.find((s) => s.stageId === state.currentStage);
    if (!stage) throw new Error(`unknown stage: ${state.currentStage}`);

    if (stage.kind === 'terminal') {
      this.#db
        .prepare("UPDATE graph_journeys SET status = 'completed', updated_at_ms = ? WHERE instance_id = ?")
        .run(opts.nowMs, instanceId);
      return this.getInstance(instanceId)!;
    }

    if (stage.kind === 'graph_run') {
      const result = await opts.runGraphStage(stage, state);
      this.#appendEvent({
        instanceId,
        stageId: stage.stageId,
        eventKind: 'graph_run_completed',
        runId: result.runId,
        sessionId: result.sessionId ?? null,
        outcome: result.outcome,
        fromStage: stage.stageId,
        toStage: null,
        actor: opts.actor,
        summary: result.summary,
        atMs: opts.nowMs,
      });
      return this.#transitionTo(state, spec, result.outcome, opts.actor, opts.nowMs);
    }

    // Enter durable waiting state for wait_event / wait_timer / wait_approval / human_step
    const waitingKind: NonNullable<JourneyInstanceState['waitingKind']> =
      stage.kind === 'wait_event'
        ? 'event'
        : stage.kind === 'wait_timer'
          ? 'timer'
          : stage.kind === 'wait_approval'
            ? 'approval'
            : 'human_step';
    const waitingRef =
      stage.kind === 'wait_event'
        ? (stage.waitEventType ?? null)
        : stage.kind === 'wait_approval'
          ? (stage.approvalPrompt ?? stage.label)
          : stage.label;
    const wakeAtMs = stage.kind === 'wait_timer' ? opts.nowMs + (stage.waitDelayMs ?? 0) : null;

    this.#db
      .prepare(
        `UPDATE graph_journeys
         SET status = 'waiting', waiting_kind = ?, waiting_ref = ?, wake_at_ms = ?, updated_at_ms = ?
         WHERE instance_id = ?`,
      )
      .run(waitingKind, waitingRef, wakeAtMs, opts.nowMs, instanceId);

    this.#appendEvent({
      instanceId,
      stageId: stage.stageId,
      eventKind: 'wait_entered',
      runId: null,
      sessionId: null,
      outcome: null,
      fromStage: stage.stageId,
      toStage: null,
      actor: opts.actor,
      summary: `waiting on ${waitingKind}: ${waitingRef ?? stage.stageId}`,
      atMs: opts.nowMs,
    });

    return this.getInstance(instanceId)!;
  }

  resumeFromWait(instanceId: string, spec: JourneySpec, signal: JourneyResumeSignal): JourneyInstanceState {
    const state = this.getInstance(instanceId);
    if (!state) throw new Error(`journey instance not found: ${instanceId}`);
    if (state.status !== 'waiting') {
      throw new Error(`journey ${instanceId} is not waiting (status=${state.status})`);
    }
    if (state.waitingKind !== signal.kind) {
      throw new Error(`signal kind ${signal.kind} does not match waiting kind ${state.waitingKind}`);
    }

    let outcome: string;
    let summary: string;

    if (signal.kind === 'event') {
      if (state.waitingRef && signal.eventType !== state.waitingRef) {
        throw new Error(`event ${signal.eventType} does not match expected ${state.waitingRef}`);
      }
      outcome = 'event';
      summary = signal.summary;
    } else if (signal.kind === 'timer') {
      if (state.wakeAtMs !== null && signal.nowMs < state.wakeAtMs) {
        throw new Error(`timer not due yet (now=${signal.nowMs} < wakeAt=${state.wakeAtMs})`);
      }
      outcome = 'timer_fired';
      summary = 'wait timer fired';
    } else if (signal.kind === 'approval') {
      outcome = signal.decision;
      summary = signal.summary;
    } else {
      outcome = signal.outcome;
      summary = signal.summary;
    }

    this.#appendEvent({
      instanceId,
      stageId: state.currentStage,
      eventKind: 'wait_resumed',
      runId: null,
      sessionId: null,
      outcome,
      fromStage: state.currentStage,
      toStage: null,
      actor: signal.actor,
      summary,
      atMs: signal.nowMs,
    });

    return this.#transitionTo(state, spec, outcome, signal.actor, signal.nowMs);
  }

  buildTimelineView(instanceId: string): JourneyTimelineView {
    const instance = this.getInstance(instanceId);
    if (!instance) throw new Error(`journey instance not found: ${instanceId}`);

    const rows = this.#db
      .prepare(
        `SELECT seq, instance_id, stage_id, event_kind, run_id, session_id, outcome, from_stage, to_stage, actor, summary, at_ms
         FROM graph_journey_timeline WHERE instance_id = ? ORDER BY seq ASC`,
      )
      .all(instanceId) as Array<{
      seq: number;
      instance_id: string;
      stage_id: string;
      event_kind: JourneyTimelineEntry['eventKind'];
      run_id: string | null;
      session_id: string | null;
      outcome: string | null;
      from_stage: string | null;
      to_stage: string | null;
      actor: string;
      summary: string;
      at_ms: number;
    }>;

    const entries: JourneyTimelineEntry[] = rows.map((r) => ({
      seq: r.seq,
      instanceId: r.instance_id,
      stageId: r.stage_id,
      eventKind: r.event_kind,
      runId: r.run_id,
      sessionId: r.session_id,
      outcome: r.outcome,
      fromStage: r.from_stage,
      toStage: r.to_stage,
      actor: r.actor,
      summary: r.summary,
      atMs: r.at_ms,
    }));

    const linkedRunIds = Array.from(new Set(entries.map((e) => e.runId).filter((v): v is string => v !== null)));
    const linkedSessionIds = Array.from(new Set(entries.map((e) => e.sessionId).filter((v): v is string => v !== null)));
    const branchHistory = entries
      .filter((e) => e.eventKind === 'branch_taken' && e.fromStage && e.toStage && e.outcome)
      .map((e) => ({
        fromStage: e.fromStage!,
        toStage: e.toStage!,
        outcome: e.outcome!,
        atMs: e.atMs,
      }));

    const payload = {
      schemaVersion: 'graph-journey-timeline@1' as const,
      instance,
      linkedRunIds,
      linkedSessionIds,
      branchHistory,
      entries,
    };
    const digestSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    return { ...payload, digestSha256 };
  }
}
