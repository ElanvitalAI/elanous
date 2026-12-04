/**
 * WORKER-SELECTOR-TA-VS-HAND (0.4.4 P1) — policy-driven `kind: auto` worker selector.
 *
 * Reads `graphs/policies/worker-selector.yaml` and inspects structured cell nature fields
 * (`nature`, `dispatchKind`, `kind`, `doneProof`, `doneCriterion`, `isolation`, `parallel`,
 * `batchSize`, `priorAttempts`, `refs`, `humanInLoop`) — never free-text title guessing —
 * to route between `ta` (graph/test harness worker) and `hand` (`손 탭` interactive pane worker),
 * and formats/records the selection result and reason onto cell evidence.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import {
  isWorkerSourceKind,
  type WorkerSourceKind,
} from '../els/worker-registry.js';
import {
  BINDING_KINDS,
  WORKER_ROLES,
  type BindingKind,
  type WorkerKind as NexusWorkerKind,
  type WorkerRole,
} from '../nexus/worker-registry/types.js';
import {
  listChecklist,
  setItemIfSnapshot,
  type Checklist,
  type ChecklistItem,
} from '../release-loop/checklist.js';
import {
  WORKER_KINDS,
  type WorkerIsolation,
  type WorkerKind as ContractWorkerKind,
} from './contract.js';

export type SelectorTargetId = 'ta' | 'hand';

export interface SelectorTargetConfig {
  readonly id: SelectorTargetId;
  readonly label: string;
  readonly contractKind: Exclude<ContractWorkerKind, 'auto'>;
  readonly sourceKind: WorkerSourceKind;
  readonly dispatchKind: string;
  readonly role: WorkerRole;
  readonly bindings: readonly BindingKind[];
}

export interface SelectorTraitRule {
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  readonly natureKey: string;
}

export interface WorkerSelectorPolicy {
  readonly targets: Readonly<Record<SelectorTargetId, SelectorTargetConfig>>;
  readonly defaults: {
    readonly requestedKind: ContractWorkerKind;
    readonly tieBreaker: SelectorTargetId;
    readonly hardRouteTraits: readonly string[];
    readonly fallbackReason: string;
  };
  readonly thresholds: {
    readonly minBatchSize: number;
    readonly minPriorAttemptsForDebugging: number;
    readonly minRefsForLongContext: number;
    readonly minMarginForTa: number;
  };
  readonly evidence: {
    readonly linePrefix: string;
    readonly maxReasonLength: number;
  };
  readonly fields: {
    readonly isolatedValues: readonly string[];
    readonly taProofUniverses: readonly string[];
    readonly reproducibleUniverses: readonly string[];
    readonly designDispatchKinds: readonly string[];
    readonly opsDispatchKinds: readonly string[];
    readonly humanCellKinds: readonly string[];
    readonly liveProofUniverses: readonly string[];
  };
  readonly traits: {
    readonly ta: readonly SelectorTraitRule[];
    readonly hand: readonly SelectorTraitRule[];
  };
}

export interface WorkerSelectionCell {
  readonly id: string;
  readonly title?: string;
  readonly kind?: string;
  readonly dispatchKind?: string;
  readonly doneCriterion?: string;
  readonly doneProof?: { readonly universe: string; readonly command: string };
  readonly refs?: readonly string[];
  readonly nature?: Readonly<Record<string, boolean>>;
  readonly isolation?: WorkerIsolation | string;
  readonly parallel?: boolean;
  readonly batchSize?: number;
  readonly priorAttempts?: number;
  readonly humanInLoop?: boolean;
}

export interface MatchedWorkerTrait {
  readonly side: SelectorTargetId;
  readonly id: string;
  readonly label: string;
  readonly weight: number;
  readonly signal: string;
}

export interface WorkerSelectionDecision {
  readonly cellId: string;
  readonly requestedKind: ContractWorkerKind;
  readonly mode: 'auto' | 'explicit';
  readonly selected: SelectorTargetId;
  readonly target: SelectorTargetConfig;
  readonly contractKind: Exclude<ContractWorkerKind, 'auto'>;
  readonly nexusKind: NexusWorkerKind;
  readonly sourceKind: WorkerSourceKind;
  readonly scores: Readonly<Record<SelectorTargetId, number>>;
  readonly matchedTraits: readonly MatchedWorkerTrait[];
  readonly hardRoutedBy: string | null;
  readonly tieBroken: boolean;
  readonly reason: string;
  readonly evidenceLine: string;
}

export interface CellEvidencePort {
  getCell(version: string, cellId: string): ChecklistItem | undefined;
  updateEvidence(
    version: string,
    cellId: string,
    nextEvidence: string,
    snapshot: Pick<ChecklistItem, 'title' | 'status' | 'evidence'>,
    by: string,
  ): void;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [];
const nonNegInt = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const posNum = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

export const workerSelectorPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'worker-selector.yaml');

const SOURCE_TO_NEXUS_KIND: Readonly<Record<WorkerSourceKind, NexusWorkerKind>> = {
  eln: 'pane-agent',
  shell: 'shell',
  script: 'script',
  pod: 'cli',
  cli: 'cli',
  mission: 'inline-agent',
  browser: 'browser',
};

function parseTarget(raw: unknown, id: SelectorTargetId, errors: string[]): SelectorTargetConfig | null {
  if (!isObj(raw)) {
    errors.push(`targets.${id}: must be a mapping`);
    return null;
  }
  const label = str(raw.label);
  const contractKindRaw = str(raw.contract_kind);
  const sourceKindRaw = str(raw.source_kind);
  const dispatchKind = str(raw.dispatch_kind);
  const roleRaw = str(raw.role);
  const bindingsRaw = strArr(raw.bindings);
  if (!label) errors.push(`targets.${id}.label: non-empty string required`);
  if (!WORKER_KINDS.includes(contractKindRaw as ContractWorkerKind) || contractKindRaw === 'auto') {
    errors.push(`targets.${id}.contract_kind: invalid non-auto worker kind (${contractKindRaw})`);
  }
  if (!isWorkerSourceKind(sourceKindRaw)) {
    errors.push(`targets.${id}.source_kind: invalid source kind (${sourceKindRaw})`);
  }
  if (!dispatchKind) errors.push(`targets.${id}.dispatch_kind: non-empty string required`);
  if (!(WORKER_ROLES as readonly string[]).includes(roleRaw)) {
    errors.push(`targets.${id}.role: invalid worker role (${roleRaw})`);
  }
  if (!bindingsRaw.length || bindingsRaw.some((b) => !(BINDING_KINDS as readonly string[]).includes(b))) {
    errors.push(`targets.${id}.bindings: non-empty valid binding list required`);
  }
  if (errors.length) return null;
  return {
    id,
    label,
    contractKind: contractKindRaw as Exclude<ContractWorkerKind, 'auto'>,
    sourceKind: sourceKindRaw as WorkerSourceKind,
    dispatchKind,
    role: roleRaw as WorkerRole,
    bindings: bindingsRaw as BindingKind[],
  };
}

function parseTraitList(raw: unknown, side: SelectorTargetId, errors: string[]): SelectorTraitRule[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(`traits.${side}: non-empty list required`);
    return [];
  }
  const seen = new Set<string>();
  const out: SelectorTraitRule[] = [];
  for (const [idx, item] of raw.entries()) {
    if (!isObj(item)) {
      errors.push(`traits.${side}[${idx}]: mapping required`);
      continue;
    }
    const id = str(item.id);
    const label = str(item.label);
    const natureKey = str(item.nature_key);
    const weight = posNum(item.weight);
    if (!id || seen.has(id)) errors.push(`traits.${side}[${idx}].id: unique non-empty id required`);
    if (!label) errors.push(`traits.${side}[${idx}].label: non-empty label required`);
    if (!natureKey) errors.push(`traits.${side}[${idx}].nature_key: non-empty nature_key required`);
    if (weight === null) errors.push(`traits.${side}[${idx}].weight: positive number required`);
    seen.add(id);
    if (id && label && natureKey && weight !== null) out.push({ id, label, weight, natureKey });
  }
  return out;
}

/** Parse and validate `graphs/policies/worker-selector.yaml`. Fail-closed: any error yields `policy: null`. */
export function parseWorkerSelectorPolicy(doc: unknown): { policy: WorkerSelectorPolicy | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(doc)) return { policy: null, errors: ['worker-selector policy: mapping required'] };
  if (doc.version !== 1) errors.push('version: must be 1');

  const rawTargets = isObj(doc.targets) ? doc.targets : {};
  const taTarget = parseTarget(rawTargets.ta, 'ta', errors);
  const handTarget = parseTarget(rawTargets.hand, 'hand', errors);

  const rawDefaults = isObj(doc.defaults) ? doc.defaults : {};
  const requestedKind = str(rawDefaults.requested_kind);
  const tieBreaker = str(rawDefaults.tie_breaker);
  const hardRouteTraits = strArr(rawDefaults.hard_route_traits);
  const fallbackReason = str(rawDefaults.fallback_reason);
  if (!WORKER_KINDS.includes(requestedKind as ContractWorkerKind)) {
    errors.push(`defaults.requested_kind: invalid worker kind (${requestedKind})`);
  }
  if (tieBreaker !== 'ta' && tieBreaker !== 'hand') {
    errors.push(`defaults.tie_breaker: must be ta or hand (${tieBreaker})`);
  }
  if (!fallbackReason) errors.push('defaults.fallback_reason: non-empty string required');

  const rawThresholds = isObj(doc.thresholds) ? doc.thresholds : {};
  const minBatchSize = nonNegInt(rawThresholds.min_batch_size);
  const minPriorAttemptsForDebugging = nonNegInt(rawThresholds.min_prior_attempts_for_debugging);
  const minRefsForLongContext = nonNegInt(rawThresholds.min_refs_for_long_context);
  const minMarginForTa = nonNegInt(rawThresholds.min_margin_for_ta);
  if (minBatchSize === null || minBatchSize < 1) errors.push('thresholds.min_batch_size: integer >= 1 required');
  if (minPriorAttemptsForDebugging === null) errors.push('thresholds.min_prior_attempts_for_debugging: non-negative int required');
  if (minRefsForLongContext === null || minRefsForLongContext < 1) errors.push('thresholds.min_refs_for_long_context: integer >= 1 required');
  if (minMarginForTa === null) errors.push('thresholds.min_margin_for_ta: non-negative int required');

  const rawEvidence = isObj(doc.evidence) ? doc.evidence : {};
  const linePrefix = str(rawEvidence.line_prefix);
  const maxReasonLength = nonNegInt(rawEvidence.max_reason_length);
  if (!linePrefix) errors.push('evidence.line_prefix: non-empty string required');
  if (maxReasonLength === null || maxReasonLength < 32) {
    errors.push('evidence.max_reason_length: integer >= 32 required');
  }

  const rawFields = isObj(doc.fields) ? doc.fields : {};
  const isolatedValues = strArr(rawFields.isolated_values);
  const taProofUniverses = strArr(rawFields.ta_proof_universes);
  const reproducibleUniverses = strArr(rawFields.reproducible_universes);
  const designDispatchKinds = strArr(rawFields.design_dispatch_kinds);
  const opsDispatchKinds = strArr(rawFields.ops_dispatch_kinds);
  const humanCellKinds = strArr(rawFields.human_cell_kinds);
  const liveProofUniverses = strArr(rawFields.live_proof_universes);
  if (!isolatedValues.length || !taProofUniverses.length || !opsDispatchKinds.length) {
    errors.push('fields: isolated_values, ta_proof_universes, and ops_dispatch_kinds must be non-empty');
  }

  const rawTraits = isObj(doc.traits) ? doc.traits : {};
  const taTraits = parseTraitList(rawTraits.ta, 'ta', errors);
  const handTraits = parseTraitList(rawTraits.hand, 'hand', errors);

  const allTraitIds = new Set([...taTraits, ...handTraits].map((t) => t.id));
  for (const h of hardRouteTraits) {
    if (!allTraitIds.has(h)) errors.push(`defaults.hard_route_traits: unknown trait ${h}`);
  }

  if (errors.length || !taTarget || !handTarget) return { policy: null, errors };
  return {
    policy: {
      targets: { ta: taTarget, hand: handTarget },
      defaults: {
        requestedKind: requestedKind as ContractWorkerKind,
        tieBreaker: tieBreaker as SelectorTargetId,
        hardRouteTraits,
        fallbackReason,
      },
      thresholds: {
        minBatchSize: minBatchSize!,
        minPriorAttemptsForDebugging: minPriorAttemptsForDebugging!,
        minRefsForLongContext: minRefsForLongContext!,
        minMarginForTa: minMarginForTa!,
      },
      evidence: {
        linePrefix,
        maxReasonLength: maxReasonLength!,
      },
      fields: {
        isolatedValues,
        taProofUniverses,
        reproducibleUniverses,
        designDispatchKinds,
        opsDispatchKinds,
        humanCellKinds,
        liveProofUniverses,
      },
      traits: { ta: taTraits, hand: handTraits },
    },
    errors: [],
  };
}

export function loadWorkerSelectorPolicy(path = workerSelectorPolicyPath()): {
  policy: WorkerSelectorPolicy | null;
  errors: string[];
} {
  if (!existsSync(path)) return { policy: null, errors: [`worker-selector policy missing: ${path}`] };
  try {
    return parseWorkerSelectorPolicy(parse(readFileSync(path, 'utf8')));
  } catch (error) {
    return { policy: null, errors: [`worker-selector policy parse failed: ${(error as Error).message}`] };
  }
}

type TraitSignalDetector = (cell: WorkerSelectionCell, policy: WorkerSelectorPolicy) => string | null;

const TRAIT_DETECTORS: Readonly<Record<string, TraitSignalDetector>> = {
  clear_done: (cell) => {
    if (cell.doneProof?.universe?.trim() && cell.doneProof?.command?.trim()) {
      return `doneProof=${cell.doneProof.universe}`;
    }
    if (cell.doneCriterion?.trim()) return 'doneCriterion';
    return null;
  },
  test_verification: (cell, policy) => {
    const u = cell.doneProof?.universe?.trim().toLowerCase();
    return u && policy.fields.taProofUniverses.includes(u) ? `doneProof.universe=${u}` : null;
  },
  parallel_batch: (cell, policy) => {
    if (cell.parallel === true) return 'parallel=true';
    if (typeof cell.batchSize === 'number' && cell.batchSize >= policy.thresholds.minBatchSize) {
      return `batchSize=${cell.batchSize}`;
    }
    return null;
  },
  isolation_needed: (cell, policy) => {
    const iso = cell.isolation?.trim();
    return iso && policy.fields.isolatedValues.includes(iso) ? `isolation=${iso}` : null;
  },
  reproducible: (cell, policy) => {
    const u = cell.doneProof?.universe?.trim().toLowerCase();
    return u && policy.fields.reproducibleUniverses.includes(u) ? `doneProof.universe=${u}` : null;
  },
  exploration: () => null,
  design: (cell, policy) => {
    const dk = cell.dispatchKind?.trim().toLowerCase();
    return dk && policy.fields.designDispatchKinds.includes(dk) ? `dispatchKind=${dk}` : null;
  },
  debugging: (cell, policy) =>
    typeof cell.priorAttempts === 'number' && cell.priorAttempts >= policy.thresholds.minPriorAttemptsForDebugging
      ? `priorAttempts=${cell.priorAttempts}`
      : null,
  long_context: (cell, policy) => {
    const n = cell.refs?.length ?? 0;
    return n >= policy.thresholds.minRefsForLongContext ? `refs=${n}` : null;
  },
  ops_infra: (cell, policy) => {
    const dk = cell.dispatchKind?.trim().toLowerCase();
    return dk && policy.fields.opsDispatchKinds.includes(dk) ? `dispatchKind=${dk}` : null;
  },
  human_in_loop: (cell, policy) => {
    if (cell.humanInLoop === true) return 'humanInLoop=true';
    const k = cell.kind?.trim().toLowerCase();
    if (k && policy.fields.humanCellKinds.includes(k)) return `kind=${k}`;
    const u = cell.doneProof?.universe?.trim().toLowerCase();
    if (u && policy.fields.liveProofUniverses.includes(u)) return `doneProof.universe=${u}`;
    return null;
  },
};

function evaluateTraits(
  side: SelectorTargetId,
  rules: readonly SelectorTraitRule[],
  cell: WorkerSelectionCell,
  policy: WorkerSelectorPolicy,
): MatchedWorkerTrait[] {
  const matched: MatchedWorkerTrait[] = [];
  for (const rule of rules) {
    const explicit = cell.nature?.[rule.natureKey];
    if (explicit === false) continue;
    const signal = explicit === true ? `nature.${rule.natureKey}=true` : TRAIT_DETECTORS[rule.id]?.(cell, policy) ?? null;
    if (signal) matched.push({ side, id: rule.id, label: rule.label, weight: rule.weight, signal });
  }
  return matched;
}

function clipReason(raw: string, maxLen: number): string {
  const clean = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length <= maxLen ? clean : `${clean.slice(0, maxLen - 1)}…`;
}

export function formatWorkerSelectionEvidence(
  decision: Omit<WorkerSelectionDecision, 'evidenceLine'>,
  policy: WorkerSelectorPolicy,
): string {
  const traitSummary =
    decision.matchedTraits.length > 0
      ? decision.matchedTraits
          .filter((t) => t.side === decision.selected)
          .map((t) => `${t.id}(${t.label})`)
          .join('+') || decision.matchedTraits.map((t) => `${t.side}:${t.id}`).join('+')
      : 'none';
  return `${policy.evidence.linePrefix} cell=${decision.cellId} selected=${decision.selected} kind=${decision.contractKind} score=${decision.scores.ta}/${decision.scores.hand} traits=${traitSummary} reason=${decision.reason}`;
}

/**
 * Resolve `requestedKind` (default `'auto'`) against structured cell nature fields + `WorkerSelectorPolicy`.
 */
export function selectWorkerForCell(
  cell: WorkerSelectionCell,
  policy: WorkerSelectorPolicy,
  opts: { readonly requestedKind?: ContractWorkerKind } = {},
): WorkerSelectionDecision {
  if (!cell.id.trim()) throw new Error('worker selector requires a non-empty cell.id');
  const requestedKind = opts.requestedKind ?? policy.defaults.requestedKind;
  const matchedTraits = [
    ...evaluateTraits('ta', policy.traits.ta, cell, policy),
    ...evaluateTraits('hand', policy.traits.hand, cell, policy),
  ];
  const taScore = matchedTraits.filter((t) => t.side === 'ta').reduce((sum, t) => sum + t.weight, 0);
  const handScore = matchedTraits.filter((t) => t.side === 'hand').reduce((sum, t) => sum + t.weight, 0);
  const scores: Readonly<Record<SelectorTargetId, number>> = { ta: taScore, hand: handScore };

  let mode: 'auto' | 'explicit' = 'auto';
  let selected: SelectorTargetId;
  let contractKind: Exclude<ContractWorkerKind, 'auto'>;
  let hardRoutedBy: string | null = null;
  let tieBroken = false;
  let rawReason: string;

  if (requestedKind !== 'auto') {
    mode = 'explicit';
    selected = requestedKind === policy.targets.ta.contractKind ? 'ta' : 'hand';
    contractKind = requestedKind;
    rawReason = `explicit workerKind=${requestedKind} requested (auto bypassed)`;
  } else {
    const hardMatch = matchedTraits.find((t) => policy.defaults.hardRouteTraits.includes(t.id));
    if (hardMatch) {
      selected = hardMatch.side;
      hardRoutedBy = hardMatch.id;
      rawReason = `hard-route ${hardMatch.label} [${hardMatch.signal}] -> ${selected} (TA=${taScore}, hand=${handScore})`;
    } else if (taScore - handScore >= policy.thresholds.minMarginForTa && taScore > handScore) {
      selected = 'ta';
      const winners = matchedTraits.filter((t) => t.side === 'ta').map((t) => `${t.label}[${t.signal}]`).join(', ');
      rawReason = `TA=${taScore} > hand=${handScore}: ${winners}`;
    } else if (handScore > taScore) {
      selected = 'hand';
      const winners = matchedTraits.filter((t) => t.side === 'hand').map((t) => `${t.label}[${t.signal}]`).join(', ');
      rawReason = `hand=${handScore} > TA=${taScore}: ${winners}`;
    } else {
      selected = policy.defaults.tieBreaker;
      tieBroken = true;
      const summary =
        matchedTraits.length > 0
          ? matchedTraits.map((t) => `${t.side}:${t.label}[${t.signal}]`).join(', ')
          : policy.defaults.fallbackReason;
      rawReason = `tie-break(${selected}) TA=${taScore} hand=${handScore}: ${summary}`;
    }
    contractKind = policy.targets[selected].contractKind;
  }

  const target = policy.targets[selected];
  const reason = clipReason(rawReason, policy.evidence.maxReasonLength);
  const baseDecision: Omit<WorkerSelectionDecision, 'evidenceLine'> = {
    cellId: cell.id,
    requestedKind,
    mode,
    selected,
    target,
    contractKind,
    nexusKind: SOURCE_TO_NEXUS_KIND[target.sourceKind],
    sourceKind: target.sourceKind,
    scores,
    matchedTraits,
    hardRoutedBy,
    tieBroken,
    reason,
  };
  return {
    ...baseDecision,
    evidenceLine: formatWorkerSelectionEvidence(baseDecision, policy),
  };
}

/** Idempotently insert or replace the selector's tagged line in cell evidence while preserving all human lines. */
export function applyWorkerSelectionEvidence(
  existingEvidence: string | undefined,
  decision: WorkerSelectionDecision,
  policy: WorkerSelectorPolicy,
): string {
  const prefix = policy.evidence.linePrefix;
  const targetMarker = `${prefix} cell=${decision.cellId} `;
  const prior = existingEvidence ?? '';
  if (!prior) return decision.evidenceLine;
  const lines = prior.split('\n');
  const existingIdx = lines.findIndex((line) => line.replace(/\r$/, '').startsWith(targetMarker));
  if (existingIdx >= 0) {
    lines[existingIdx] = decision.evidenceLine;
    return lines.join('\n');
  }
  return `${prior}\n${decision.evidenceLine}`;
}

export function createChecklistEvidencePort(): CellEvidencePort {
  return {
    getCell: (version, cellId) => listChecklist(version).items.find((item) => item.id === cellId),
    updateEvidence: (version, cellId, nextEvidence, snapshot, by) => {
      setItemIfSnapshot(version, cellId, { evidence: nextEvidence }, by, snapshot);
    },
  };
}

/** Build an in-memory checklist evidence port for E4 simulation tests (no HQ ledger mutation). */
export function createMemoryEvidencePort(seedItems: readonly ChecklistItem[]): CellEvidencePort & {
  items(): readonly ChecklistItem[];
} {
  const byId = new Map<string, ChecklistItem>(seedItems.map((item) => [item.id, { ...item }]));
  return {
    getCell: (_version, cellId) => byId.get(cellId),
    updateEvidence: (_version, cellId, nextEvidence, snapshot, by) => {
      const current = byId.get(cellId);
      if (!current) throw new Error(`missing cell: ${cellId}`);
      if (
        current.title !== snapshot.title ||
        current.status !== snapshot.status ||
        current.evidence !== snapshot.evidence
      ) {
        throw new Error(`snapshot conflict on ${cellId}`);
      }
      byId.set(cellId, {
        ...current,
        evidence: nextEvidence,
        updatedBy: by,
      });
    },
    items: () => [...byId.values()],
  };
}

export function recordWorkerSelectionEvidence(
  port: CellEvidencePort,
  version: string,
  cellId: string,
  decision: WorkerSelectionDecision,
  by: string,
  policy: WorkerSelectorPolicy,
): { readonly updated: boolean; readonly evidence: string } {
  const item = port.getCell(version, cellId);
  if (!item) throw new Error(`cell not found in ${version}: ${cellId}`);
  const nextEvidence = applyWorkerSelectionEvidence(item.evidence, decision, policy);
  if (nextEvidence === (item.evidence ?? '')) return { updated: false, evidence: nextEvidence };
  port.updateEvidence(
    version,
    cellId,
    nextEvidence,
    { title: item.title, status: item.status, evidence: item.evidence },
    by,
  );
  return { updated: true, evidence: nextEvidence };
}

export function selectionCellFromChecklistItem(item: ChecklistItem): WorkerSelectionCell {
  return {
    id: item.id,
    title: item.title,
    ...(item.kind ? { kind: item.kind } : {}),
    ...(item.dispatchKind ? { dispatchKind: item.dispatchKind } : {}),
    ...(item.doneCriterion ? { doneCriterion: item.doneCriterion } : {}),
    ...(item.doneProof ? { doneProof: item.doneProof } : {}),
    ...(item.refs ? { refs: item.refs } : {}),
    ...(item.nature ? { nature: item.nature } : {}),
  };
}
