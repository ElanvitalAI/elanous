// AGENT-AS-WORKER (WORKER-UNIFY §6-5 · 0.4.4 P1):
// Unified bridge projecting Agent tool spawns (inline-agent / pane-agent), background els child tabs,
// AgentOutput & completion contract events (src/worker/contract.ts), and (a) LOOP-AGENT-SCALE-OUT
// leased capsules (lease key = cell+head) through ONE spawn entry on Nexus WorkerRegistryStore.
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  createUnifiedWorkerRegistry,
  type UnifiedWorker,
  type UnifiedWorkerRegistry,
  type WorkerCompletionOutcome,
} from '../../els/worker-registry.js';
import type { OutputStreamName, ToolPhase, WorkerOwnEvent, WorkerState } from '../../worker/contract.js';
import { getElanousConfigDirOverride } from '../../elanous-config-dir.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import { getTestStateRoot, nexusRootDir } from '../paths.js';
import { workerStateBadge, type WorkerBadgeProjection } from './els-report.js';
import { readSubagentUxFromStore, type SubagentUxProjection } from './subagent-ux.js';
import { WorkerRegistryStore } from './store.js';
import type { WorkerRow, WorkerWatchEvent } from './types.js';

export type AgentWorkerKind = 'inline-agent' | 'pane-agent';

export interface AgentWorkerSpawnInput {
  readonly workerId: string;
  readonly kind: AgentWorkerKind;
  readonly goal: string;
  /** Calling turn / parent task / parent agent id. */
  readonly parent: string;
  /** Session / fanout group id. */
  readonly fanout: string;
  /** Owning session / seat / capsule id (enforces same-owner re-registration guard). */
  readonly owner?: string | null;
  readonly host?: string;
  readonly budget?: string;
  readonly isolation?: string;
  readonly background?: boolean;
  readonly paneId?: string;
  readonly eventId?: string;
}

export interface AgentWorkerContractRecord {
  readonly seq: number;
  readonly workerId: string;
  readonly paneId: string | null;
  readonly eventId: string | null;
  readonly event: WorkerOwnEvent;
  readonly at: string;
}

export interface ElsChildTabProjection {
  readonly paneId: string;
  readonly workerId: string;
  readonly parent: string | null;
  readonly group: string | null;
  readonly title: string;
  readonly kind: AgentWorkerKind;
  readonly state: WorkerState;
  readonly badge: WorkerBadgeProjection;
}

export interface AgentWorkerSpawnResult {
  readonly row: WorkerRow;
  readonly paneId: string | null;
  readonly eventId: string;
}

export interface AgentWorkerStopResult {
  readonly stopped: boolean;
  readonly workerId: string;
  readonly reason: string;
  readonly siblingsRunning: number;
}

export interface LeasedCapsuleSpawnInput {
  readonly agentId: string;
  readonly cellId: string;
  readonly head: string;
  readonly goal: string;
  readonly capsuleId: string;
  readonly host?: string;
  readonly budget?: string;
  readonly paneId?: string;
  readonly workerId?: string;
  readonly fanout?: string;
  readonly eventId?: string;
  readonly stopHandler?: (reason?: string) => void;
}

export interface AgentWorkerBridgeOpts {
  readonly store: WorkerRegistryStore;
  /** Optional UnifiedWorkerRegistry (els tab projection); when provided, background/pane-agent workers project as els child tabs. */
  readonly tabs?: UnifiedWorkerRegistry;
  readonly now?: () => Date;
  /** SUBAGENT-WIP-INVISIBLE — the seat this process serves (a hand TUI): stamped as `capabilities.parentSeat` on every
   *  spawn, so the census and the pull doors see «this seat waits on N children» (src/worker/waiting-on-children.ts). */
  readonly seat?: string | null;
}

type ContractListener = (record: AgentWorkerContractRecord) => void;

interface LiveWorkerEntry {
  readonly stopHandler: ((reason?: string) => void) | null;
  readonly completionListeners: Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>;
  terminal: boolean;
  paneId: string | null;
  background: boolean;
}

const isTerminalWorkerState = (state: WorkerState): boolean => state === 'done' || state === 'failed';

/** Canonical lease key for (a) LOOP-AGENT-SCALE-OUT leased capsules: `cell+head`. */
export function formatCapsuleLeaseKey(cellId: string, head: string): string {
  return `${cellId.trim()}@${head.trim()}`;
}

export class AgentWorkerBridge {
  readonly store: WorkerRegistryStore;
  private readonly tabs: UnifiedWorkerRegistry | null;
  private readonly now: () => Date;
  private readonly seat: string | null;
  private readonly live = new Map<string, LiveWorkerEntry>();
  private readonly contractLog: AgentWorkerContractRecord[] = [];
  private readonly contractListeners = new Set<ContractListener>();
  private contractSeq = 0;

  constructor(opts: AgentWorkerBridgeOpts) {
    this.store = opts.store;
    this.tabs = opts.tabs ?? null;
    this.now = opts.now ?? (() => new Date());
    this.seat = opts.seat?.trim() ? opts.seat.trim().toUpperCase() : null;
  }

  private emitContract(workerId: string, paneId: string | null, eventId: string | null, event: WorkerOwnEvent): AgentWorkerContractRecord {
    this.contractSeq += 1;
    const record: AgentWorkerContractRecord = {
      seq: this.contractSeq,
      workerId,
      paneId,
      eventId,
      event,
      at: this.now().toISOString(),
    };
    this.contractLog.push(record);
    for (const listener of this.contractListeners) {
      try { listener(record); } catch { /* listener failure must not break worker lifecycle */ }
    }
    return record;
  }

  private projectToTabs(row: WorkerRow, entry: LiveWorkerEntry): void {
    if (!this.tabs || !entry.paneId) return;
    // When UnifiedWorkerRegistry shares this exact WorkerRegistryStore (zero duplicate state),
    // `row` is ALREADY projected live in `this.tabs.list()`; only register into a separate store.
    const alreadyProjected = this.tabs.list().some((t) => t.id === row.id);
    const tabWorker: UnifiedWorker = {
      id: row.id,
      kind: 'eln',
      title: row.goal ?? row.id,
      host: row.host,
      place: { runtime: 'process', ...(row.host ? { host: row.host } : {}) },
      state: row.actualState,
      stop: (reason?: string) => {
        this.stopWorker(row.id, reason ?? 'stopped-from-els-tab');
      },
      onCompletion: (cb) => {
        entry.completionListeners.add(cb);
        return { dispose: () => { entry.completionListeners.delete(cb); } };
      },
    };
    if (alreadyProjected) this.tabs.attachExisting?.(tabWorker);
    else this.tabs.register(tabWorker);
  }

  /**
   * Register one Agent tool spawn (inline-agent or pane-agent) or leased capsule in Nexus WorkerRegistryStore.
   * Background and pane-agent workers receive an els child tab `paneId` and project into els child tabs.
   */
  spawnWorker(
    input: AgentWorkerSpawnInput,
    stopHandler?: (reason?: string) => void,
  ): AgentWorkerSpawnResult {
    const isBackground = input.background === true || input.kind === 'pane-agent';
    const paneId = isBackground ? (input.paneId ?? `els-tab:${input.workerId}`) : (input.paneId ?? null);
    const eventId = input.eventId ?? `spawn:${randomUUID()}`;
    const row = this.store.registerWorker({
      id: input.workerId,
      kind: input.kind,
      goal: input.goal,
      ...(input.host ? { host: input.host } : {}),
      parent: input.parent,
      fanout: input.fanout,
      ...(input.owner !== undefined && input.owner !== null ? { owner: input.owner } : {}),
      ...(input.budget ? { budget: input.budget } : {}),
      isolation: input.isolation ?? (isBackground ? 'isolated-session' : 'inline-isolated'),
      role: 'child',
      capabilities: { pid: process.pid, ...(this.seat ? { parentSeat: this.seat } : {}) },
      desiredState: 'working',
      ...(paneId ? { paneId } : {}),
      eventId,
    });
    const entry: LiveWorkerEntry = {
      stopHandler: stopHandler ?? null,
      completionListeners: new Set(),
      terminal: false,
      paneId: row.paneId,
      background: isBackground,
    };
    this.live.set(row.id, entry);
    if (isBackground) {
      this.projectToTabs(row, entry);
    }
    this.emitContract(row.id, row.paneId, eventId, { kind: 'state', state: 'working', message: input.goal });
    return { row, paneId: row.paneId, eventId };
  }

  /**
   * Contact point (a) LOOP-AGENT-SCALE-OUT: spawn a leased capsule through the EXACT SAME spawnWorker() door
   * using lease key = `cell+head` (same-owner guard in WorkerRegistryStore prevents duplicate active leases).
   */
  spawnLeasedCapsule(input: LeasedCapsuleSpawnInput): AgentWorkerSpawnResult {
    const leaseKey = formatCapsuleLeaseKey(input.cellId, input.head);
    const workerId = input.workerId ?? leaseKey;
    return this.spawnWorker(
      {
        workerId,
        kind: 'pane-agent',
        goal: input.goal,
        parent: input.agentId,
        fanout: input.fanout ?? input.cellId,
        owner: input.capsuleId,
        ...(input.host ? { host: input.host } : {}),
        ...(input.budget ? { budget: input.budget } : {}),
        isolation: 'isolated-session',
        background: true,
        paneId: input.paneId ?? `els-tab:${input.capsuleId}`,
        eventId: input.eventId ?? `lease:${leaseKey}`,
      },
      input.stopHandler,
    );
  }

  /** Promote a running foreground inline-agent to a background els child tab (e.g. after CAPSULE_SYNC_CAP_MS detach). */
  promoteToBackgroundTab(workerId: string): string | null {
    const row = this.store.getWorker(workerId);
    const entry = this.live.get(workerId);
    if (!row || !entry || entry.terminal) return null;
    if (!entry.paneId) {
      entry.paneId = `els-tab:${workerId}`;
    }
    entry.background = true;
    this.store.appendEvent({
      workerId,
      type: 'state',
      fromState: row.actualState,
      toState: row.actualState,
      paneId: entry.paneId,
      eventId: `bg:${workerId}`,
    });
    this.projectToTabs({ ...row, paneId: entry.paneId }, entry);
    return entry.paneId;
  }

  /** Record a child tool start/end as a contract `tool` event and registry watch row. */
  recordToolEvent(
    workerId: string,
    detail: { readonly name: string; readonly phase: ToolPhase; readonly ok?: boolean; readonly summary?: string },
  ): AgentWorkerContractRecord | null {
    const row = this.store.getWorker(workerId);
    const entry = this.live.get(workerId);
    if (!row || (entry && entry.terminal) || isTerminalWorkerState(row.actualState)) return null;
    const paneId = entry?.paneId ?? row.paneId;
    const eventId = `tool:${workerId}:${detail.name}:${detail.phase}`;
    const watchDetail = JSON.stringify({
      name: detail.name,
      phase: detail.phase,
      ...(detail.ok !== undefined ? { ok: detail.ok } : {}),
      ...(detail.summary ? { summary: redactSecretText(detail.summary) } : {}),
    });
    this.store.appendEvent({ workerId, type: 'tool', paneId, eventId, detail: watchDetail });
    // SUBAGENT-WIP-INVISIBLE — a tool step is the child's heartbeat (a long child is not read stale while it works).
    try { this.store.touchWorker(workerId); } catch { /* a missed beat only ages the row */ }
    return this.emitContract(workerId, paneId, eventId, {
      kind: 'tool',
      name: detail.name,
      phase: detail.phase,
      ...(detail.ok !== undefined ? { ok: detail.ok } : {}),
      ...(detail.summary !== undefined ? { summary: detail.summary } : {}),
    });
  }

  /** Record AgentOutput or child text output as a canonical contract `output` event and registry watch row. */
  recordOutputEvent(
    workerId: string,
    text: string,
    stream: OutputStreamName = 'stdout',
  ): AgentWorkerContractRecord | null {
    const row = this.store.getWorker(workerId);
    if (!row) return null;
    const entry = this.live.get(workerId);
    const paneId = entry?.paneId ?? row.paneId;
    const eventId = `output:${workerId}:${this.contractSeq + 1}`;
    this.store.appendEvent({ workerId, type: 'output', paneId, eventId });
    return this.emitContract(workerId, paneId, eventId, { kind: 'output', stream, text });
  }

  /** Record terminal completion (`done` | `error` | `aborted`) as canonical contract `state` + `result` events. */
  recordCompletion(
    workerId: string,
    detail: { readonly state: 'done' | 'error' | 'aborted'; readonly summary?: string; readonly error?: string },
  ): AgentWorkerContractRecord | null {
    const row = this.store.getWorker(workerId);
    const entry = this.live.get(workerId);
    if (!row || (entry && entry.terminal) || isTerminalWorkerState(row.actualState)) return null;
    if (entry) entry.terminal = true;

    const ok = detail.state === 'done';
    const nextState: WorkerState = ok ? 'done' : 'failed';
    const rawSummary = ok ? (detail.summary ?? '') : (detail.error ?? detail.summary ?? detail.state);
    const summary = rawSummary ? redactSecretText(rawSummary) : '';
    const paneId = entry?.paneId ?? row.paneId;
    const eventId = `result:${workerId}:${nextState}`;

    this.store.setActualState(workerId, nextState);
    this.store.appendEvent({
      workerId,
      type: 'result',
      fromState: row.actualState,
      toState: nextState,
      paneId,
      eventId,
      ...(summary ? { detail: summary.replace(/\s+/gu, ' ').trim().slice(0, 200) } : {}),
    });
    this.emitContract(workerId, paneId, eventId, { kind: 'state', state: nextState, message: summary });
    const resultRecord = this.emitContract(workerId, paneId, eventId, { kind: 'result', ok, summary });

    if (entry) {
      const outcome: WorkerCompletionOutcome = detail.state === 'done'
        ? 'done'
        : detail.state === 'aborted'
          ? 'stopped'
          : 'failed';
      for (const cb of entry.completionListeners) {
        try { cb(outcome, ok ? null : summary); } catch { /* ignore listener failure */ }
      }
      entry.completionListeners.clear();
    }
    return resultRecord;
  }

  /**
   * Stop ONE worker cleanly without disturbing sibling workers in the same parent/session group.
   * Fails closed on unknown worker id or owner mismatch when `requesterOwner` is supplied.
   */
  /** WORKER-UNIFY-STALL-DOOR-ONE — the unified registry this bridge was built with (its shell · CLI · child stop handles). */
  heldRegistry(): UnifiedWorkerRegistry | null {
    return this.tabs;
  }

  /** WORKER-UNIFY-STALL-DOOR-ONE — this bridge holds the worker's live runtime handle (it spawned it, it has not ended). */
  holds(workerId: string): boolean {
    const entry = this.live.get(workerId);
    return Boolean(entry && !entry.terminal);
  }

  stopWorker(
    workerId: string,
    reason = 'stopped-by-parent',
    opts?: { readonly requesterOwner?: string | null },
  ): AgentWorkerStopResult {
    const row = this.store.getWorker(workerId);
    if (!row) {
      return { stopped: false, workerId, reason: 'not-found', siblingsRunning: 0 };
    }
    if (opts?.requesterOwner !== undefined && row.owner !== null && row.owner !== opts.requesterOwner) {
      return { stopped: false, workerId, reason: 'not-owner', siblingsRunning: this.countRunningSiblings(row) };
    }
    const entry = this.live.get(workerId);
    if (isTerminalWorkerState(row.actualState) || entry?.terminal) {
      return { stopped: false, workerId, reason: 'already-ended', siblingsRunning: this.countRunningSiblings(row) };
    }

    // Abort only this child's runtime handle
    if (entry?.stopHandler) {
      try { entry.stopHandler(reason); } catch { /* proceed with registry terminal transition */ }
    }
    const paneId = entry?.paneId ?? row.paneId;
    this.store.appendEvent({
      workerId,
      type: 'stopped',
      fromState: row.actualState,
      toState: 'failed',
      paneId,
      eventId: `stop:${workerId}`,
      detail: redactSecretText(reason),
    });
    this.recordCompletion(workerId, { state: 'aborted', error: reason });

    return {
      stopped: true,
      workerId,
      reason,
      siblingsRunning: this.countRunningSiblings(row),
    };
  }

  private countRunningSiblings(target: WorkerRow): number {
    return this.store.listWorkers().filter((w) =>
      w.id !== target.id
      && w.parent === target.parent
      && !isTerminalWorkerState(w.actualState),
    ).length;
  }

  /** Project background/pane-agent child workers as els child tabs directly from WorkerRegistryStore. */
  listElsChildTabs(filter?: { readonly parent?: string; readonly group?: string }): ElsChildTabProjection[] {
    const rows = this.store.listWorkers();
    const out: ElsChildTabProjection[] = [];
    for (const row of rows) {
      if (row.kind !== 'inline-agent' && row.kind !== 'pane-agent') continue;
      const entry = this.live.get(row.id);
      const paneId = row.paneId ?? entry?.paneId ?? null;
      if (!paneId) continue;
      if (filter?.parent !== undefined && row.parent !== filter.parent) continue;
      if (filter?.group !== undefined && row.fanout !== filter.group) continue;
      out.push({
        paneId,
        workerId: row.id,
        parent: row.parent,
        group: row.fanout,
        title: row.goal ?? row.id,
        kind: row.kind,
        state: row.actualState,
        badge: workerStateBadge(row.actualState),
      });
    }
    return out;
  }

  listContractEvents(workerId?: string): readonly AgentWorkerContractRecord[] {
    return workerId === undefined
      ? [...this.contractLog]
      : this.contractLog.filter((r) => r.workerId === workerId);
  }

  onContractEvent(listener: ContractListener): { dispose(): void } {
    this.contractListeners.add(listener);
    return { dispose: () => { this.contractListeners.delete(listener); } };
  }

  watchEvents(sinceSeq = 0): readonly WorkerWatchEvent[] {
    return this.store.eventsSince(sinceSeq);
  }

  /** Canonical single-source UX projection shared across TUI status bar, els, and desktop/PWA. */
  uxProjection(opts?: { readonly nowMs?: number; readonly spinnerTick?: number }): SubagentUxProjection {
    return readSubagentUxFromStore(this.store, opts);
  }
}

let activeBridge: AgentWorkerBridge | null = null;
let defaultBridgeStore: WorkerRegistryStore | null = null;

function hasExplicitOrProdNexusRoot(): boolean {
  const inTest = process.env.NODE_ENV === 'test' || process.env.ELANOUS_TEST_ISOLATE === '1' || process.env.BUN_ENV === 'test';
  if (!inTest) return true;
  return Boolean(
    getTestStateRoot()
    ?? getElanousConfigDirOverride()
    ?? process.env.ELANOUS_NEXUS_DIR?.trim()
    ?? process.env.ELANOUS_STATE_DIR?.trim()
    ?? process.env.ELANOUS_CONFIG_DIR?.trim(),
  );
}

let defaultStallSweep: { stop(): void } | null = null;

export function setActiveAgentWorkerBridge(bridge: AgentWorkerBridge | null): void {
  if (bridge !== activeBridge) { defaultStallSweep?.stop(); defaultStallSweep = null; }
  if (bridge !== activeBridge && defaultBridgeStore) {
    try { defaultBridgeStore.close(); } catch { /* ignore */ }
    defaultBridgeStore = null;
  }
  activeBridge = bridge;
}

/** Stall-door holder for a unified registry (live stop handles it registered). */
export function registryHolder(registry: UnifiedWorkerRegistry): { owns(id: string): boolean; stop(id: string, reason: string): boolean } {
  return { owns: (id) => registry.owns?.(id) === true, stop: (id, reason) => registry.stop(id, reason) };
}

/** Stall-door holder for an agent bridge (subagents it spawned). */
export function bridgeHolder(bridge: AgentWorkerBridge): { owns(id: string): boolean; stop(id: string, reason: string): boolean } {
  return { owns: (id) => bridge.holds(id), stop: (id, reason) => bridge.stopWorker(id, reason).stopped };
}

/** WORKER-UNIFY-STALL-DOOR-ONE — the shared worker store (`nexusRootDir()/worker-registry.sqlite`) for a process that holds no
 *  bridge: the stop door still reads the row (exists · ended · owner). null = no store yet. The caller closes it. */
export function openSharedWorkerStore(): WorkerRegistryStore | null {
  if (!hasExplicitOrProdNexusRoot()) return null;
  const dbPath = join(nexusRootDir(), 'worker-registry.sqlite');
  return existsSync(dbPath) ? new WorkerRegistryStore(dbPath) : null;
}

export function getActiveAgentWorkerBridge(): AgentWorkerBridge | null {
  return activeBridge;
}

/** Lazily initialize and register the active AgentWorkerBridge backed by `nexusRootDir()/worker-registry.sqlite`.
 *  Returns null in unisolated unit tests that did not configure an isolated test state root. */
export function ensureDefaultAgentWorkerBridge(
  opts: { readonly storePath?: string; readonly tabs?: UnifiedWorkerRegistry } = {},
): AgentWorkerBridge | null {
  if (activeBridge) return activeBridge;
  if (!opts.storePath && !hasExplicitOrProdNexusRoot()) return null;
  const dbPath = opts.storePath ?? join(nexusRootDir(), 'worker-registry.sqlite');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const store = new WorkerRegistryStore(dbPath);
  defaultBridgeStore = store;
  const tabs = opts.tabs ?? createUnifiedWorkerRegistry({ store });
  const bridge = new AgentWorkerBridge({ store, tabs });
  activeBridge = bridge;
  // WORKER-UNIFY-STALL-DOOR-ONE: the process whose subagents beat sweeps its own stalled ones through the one stop door.
  void import('../../worker/stall-door.js').then(({ startStallSweep }) => {
    if (activeBridge === bridge) defaultStallSweep = startStallSweep({ store, holders: [registryHolder(tabs), bridgeHolder(bridge)], who: 'agent-worker:stall-door' });
  }).catch(() => { /* fail-open: no sweep, the badge still reads stalled */ });
  return activeBridge;
}
