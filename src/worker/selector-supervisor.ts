/**
 * WORKER-SELECTOR-TA-VS-HAND (0.4.4 P1) — unified WorkerRegistry supervision for TA and Hand-tab workers.
 *
 * Zero shadow state: every worker row, state badge, watch event, and stop control goes through
 * one shared `UnifiedWorkerRegistry` backed by `WorkerRegistryStore`.
 */
import {
  createUnifiedWorkerRegistry,
  type UnifiedWorker,
  type UnifiedWorkerRegistry,
  type WorkerCompletionOutcome,
  type WorkerPlace,
  type WorkerSourceKind,
} from '../els/worker-registry.js';
import type { WorkerBadgeProjection } from '../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import type { WorkerRow, WorkerWatchEvent } from '../nexus/worker-registry/types.js';
import type { WorkerKind as ContractWorkerKind, WorkerState } from './contract.js';
import {
  loadWorkerSelectorPolicy,
  recordWorkerSelectionEvidence,
  selectWorkerForCell,
  type CellEvidencePort,
  type SelectorTargetId,
  type WorkerSelectionCell,
  type WorkerSelectionDecision,
  type WorkerSelectorPolicy,
} from './selector.js';

export interface SelectorWorkerCapabilities {
  readonly selectorTrack: SelectorTargetId;
  readonly selectedBy: 'auto' | 'explicit';
  readonly contractKind: string;
  readonly dispatchKind: string;
  readonly cellId: string;
  readonly scores: Readonly<Record<SelectorTargetId, number>>;
  readonly reason: string;
}

export interface SupervisedSelectorWorker {
  readonly id: string;
  readonly track: SelectorTargetId | null;
  readonly sourceKind: WorkerSourceKind;
  readonly nexusKind: WorkerRow['kind'];
  readonly title: string;
  readonly cellId: string | null;
  readonly selectionReason: string | null;
  readonly state: WorkerState;
  readonly badge: WorkerBadgeProjection | null;
  readonly host: string | null;
  readonly owner: string | null;
  readonly role: WorkerRow['role'];
}

export interface RegisterSelectedWorkerInput {
  readonly cell: WorkerSelectionCell;
  readonly workerId: string;
  readonly requestedKind?: ContractWorkerKind;
  readonly title?: string;
  readonly host?: string | null;
  readonly owner?: string;
  readonly place?: Readonly<WorkerPlace>;
  readonly state?: WorkerState;
  readonly stop: (reason?: string) => void;
  readonly onCompletion: (cb: (outcome: WorkerCompletionOutcome, reason: string | null) => void) => { dispose(): void };
  readonly evidencePort?: CellEvidencePort;
  readonly checklistVersion?: string;
  readonly recordBy?: string;
}

export interface SelectAndRegisterResult {
  readonly decision: WorkerSelectionDecision;
  readonly row: WorkerRow;
  readonly evidenceUpdated: boolean;
}

export interface WorkerSelectorSupervisor {
  readonly policy: WorkerSelectorPolicy;
  readonly store: WorkerRegistryStore;
  readonly registry: UnifiedWorkerRegistry;
  select(cell: WorkerSelectionCell, requestedKind?: ContractWorkerKind): WorkerSelectionDecision;
  selectAndRegister(input: RegisterSelectedWorkerInput): SelectAndRegisterResult;
  listSupervised(): readonly SupervisedSelectorWorker[];
  getSupervised(workerId: string): SupervisedSelectorWorker | undefined;
  updateState(workerId: string, state: WorkerState): boolean;
  stop(workerId: string, reason?: string): boolean;
  watchEvents(sinceSeq?: number): readonly WorkerWatchEvent[];
  dispose(): void;
}

function resolvePolicy(explicit?: WorkerSelectorPolicy): WorkerSelectorPolicy {
  if (explicit) return explicit;
  const loaded = loadWorkerSelectorPolicy();
  if (!loaded.policy) throw new Error(`worker-selector policy invalid: ${loaded.errors.join('; ')}`);
  return loaded.policy;
}

function parseSelectorCapabilities(capabilitiesJson: string | null): SelectorWorkerCapabilities | null {
  if (!capabilitiesJson) return null;
  try {
    const parsed = JSON.parse(capabilitiesJson) as Partial<SelectorWorkerCapabilities>;
    if (
      (parsed.selectorTrack === 'ta' || parsed.selectorTrack === 'hand') &&
      typeof parsed.cellId === 'string' &&
      typeof parsed.reason === 'string'
    ) {
      return parsed as SelectorWorkerCapabilities;
    }
  } catch {
    // Non-selector worker row in the shared registry.
  }
  return null;
}

/**
 * Create a single shared supervisor over `WorkerRegistryStore` + `UnifiedWorkerRegistry` where both
 * TA workers and Hand-tab workers share registration, status/badges, watch stream, and stop controls.
 */
export function createWorkerSelectorSupervisor(opts: {
  readonly store?: WorkerRegistryStore;
  readonly registry?: UnifiedWorkerRegistry;
  readonly policy?: WorkerSelectorPolicy;
  readonly autoRegisterHosts?: boolean;
  readonly now?: () => Date;
} = {}): WorkerSelectorSupervisor {
  const now = opts.now ?? (() => new Date());
  const policy = resolvePolicy(opts.policy);
  const ownsStore = !opts.store;
  const store = opts.store ?? new WorkerRegistryStore(':memory:', now);
  const registry =
    opts.registry ??
    createUnifiedWorkerRegistry({
      store,
      now,
      autoRegisterHosts: opts.autoRegisterHosts ?? ownsStore,
    });

  const toSupervised = (row: WorkerRow): SupervisedSelectorWorker => {
    const listRow = registry.list().find((item) => item.id === row.id);
    const caps = parseSelectorCapabilities(row.capabilitiesJson);
    return {
      id: row.id,
      track: caps?.selectorTrack ?? null,
      sourceKind: listRow?.kind ?? (row.kind === 'pane-agent' ? 'eln' : 'mission'),
      nexusKind: row.kind,
      title: row.goal ?? row.command ?? row.id,
      cellId: caps?.cellId ?? null,
      selectionReason: caps?.reason ?? null,
      state: row.actualState,
      badge: registry.badgeFor ? registry.badgeFor(row.id) : null,
      host: row.host,
      owner: row.owner,
      role: row.role,
    };
  };

  return {
    policy,
    store,
    registry,

    select(cell, requestedKind) {
      return selectWorkerForCell(cell, policy, { ...(requestedKind ? { requestedKind } : {}) });
    },

    selectAndRegister(input) {
      const decision = selectWorkerForCell(input.cell, policy, {
        ...(input.requestedKind ? { requestedKind: input.requestedKind } : {}),
      });
      let evidenceUpdated = false;
      if (input.evidencePort && input.checklistVersion) {
        const res = recordWorkerSelectionEvidence(
          input.evidencePort,
          input.checklistVersion,
          input.cell.id,
          decision,
          input.recordBy ?? input.owner ?? 'DSP',
          policy,
        );
        evidenceUpdated = res.updated;
      }

      const capabilities: SelectorWorkerCapabilities = {
        selectorTrack: decision.selected,
        selectedBy: decision.mode,
        contractKind: decision.contractKind,
        dispatchKind: decision.target.dispatchKind,
        cellId: input.cell.id,
        scores: decision.scores,
        reason: decision.reason,
      };
      const worker: UnifiedWorker = {
        id: input.workerId,
        kind: decision.sourceKind,
        title: input.title ?? `${input.cell.id} · ${decision.target.label}`,
        host: input.host ?? null,
        ...(input.owner ? { owner: input.owner } : {}),
        role: decision.target.role,
        bindings: decision.target.bindings,
        capabilities: capabilities as unknown as Record<string, unknown>,
        ...(input.place ? { place: input.place } : {}),
        state: input.state ?? 'working',
        stop: input.stop,
        onCompletion: input.onCompletion,
      };
      registry.register(worker);
      const row = store.getWorker(input.workerId);
      if (!row) throw new Error(`registered worker missing from store: ${input.workerId}`);
      return { decision, row, evidenceUpdated };
    },

    listSupervised() {
      return store.listWorkers().map(toSupervised);
    },

    getSupervised(workerId) {
      const row = store.getWorker(workerId);
      return row ? toSupervised(row) : undefined;
    },

    updateState(workerId, state) {
      return registry.updateState ? registry.updateState(workerId, state) : store.setActualState(workerId, state) !== undefined;
    },

    stop(workerId, reason) {
      return registry.stop(workerId, reason);
    },

    watchEvents(sinceSeq = 0) {
      return registry.watchEvents ? registry.watchEvents(sinceSeq) : store.eventsSince(sinceSeq);
    },

    dispose() {
      registry.dispose();
      if (ownsStore) {
        try { store.close(); } catch { /* ignore */ }
      }
    },
  };
}
