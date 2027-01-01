// ELAN-HEMATO-IMMUNE §4.5 · T0.
// Read memory policy from immune.yaml. An invalid policy stops grading.
// Observation: the JSONL keeps treatment outcomes. Judgment: recall reports the
// matching evidence and grade. Recovery: weak or dormant memories require handoff.
//
// Planned adapters (§4.5 ④):
// - kit/knowhow supplies links to human-readable evidence.
// - kit/homeostasis/playbook.ts supplies treatment recipes.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { isDeepStrictEqual } from 'node:util';
import { withFileLockSync } from '../../storage/file-lock.js';
import { readCases } from '../case-ledger/index.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { agentHome } from '../../loop-agent/memory.js';
import { signatureKey, type AntigenSignature, type MemoryRow, type Treatment, type TreatmentGrade } from './types.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';

export interface AntibodyRepairCellPolicy {
  title: string;
  liaison_map_organ: string;
  owner?: string | null;
}

export interface AntibodyRepairCellBoard {
  has(id: string): boolean;
  add(cell: ChecklistAddInput): void;
}

export function antibodyRepairCell(signature: AntigenSignature, policy: AntibodyRepairCellPolicy): ChecklistAddInput {
  const key = signatureKey(signature);
  const id = `immune-antibody-repair-${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
  const cell: ChecklistAddInput = {
    id,
    title: policy.title,
    body: `liaison-map organ: ${policy.liaison_map_organ}\nantigen: ${key}`,
    doneCriterion: 'Repeated antigen detections create exactly one structural-repair cell',
  };
  if (policy.owner) cell.owner = policy.owner;
  return cell;
}

export function ensureAntibodyRepairCell(cell: ChecklistAddInput, board: AntibodyRepairCellBoard): boolean {
  if (board.has(cell.id)) return false;
  try {
    board.add(cell);
    return true;
  } catch (error) {
    if (board.has(cell.id)) return false;
    throw error;
  }
}

export interface MemoryPolicy {
  auto_min_success: number;
  false_positive_demote: number;
  idle_dormant_d: number;
  auto_needs_sim_replay: boolean;
}

function readIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export function loadMemoryPolicy(dir = resolve(import.meta.dir, '../../../graphs/policies')): MemoryPolicy {
  const source = readFileSync(join(dir, 'immune.yaml'), 'utf8');
  const policy = (parse(source) as { memory?: Partial<MemoryPolicy> } | null)?.memory;
  if (!policy) throw new Error('Immune policy requires a memory block');
  const { auto_min_success, false_positive_demote, idle_dormant_d, auto_needs_sim_replay } = policy;
  if (typeof auto_min_success !== 'number' || !Number.isFinite(auto_min_success) || auto_min_success < 0 || auto_min_success > 1 ||
      typeof false_positive_demote !== 'number' || !Number.isSafeInteger(false_positive_demote) || false_positive_demote < 1 ||
      typeof idle_dormant_d !== 'number' || !Number.isFinite(idle_dormant_d) || idle_dormant_d <= 0 ||
      typeof auto_needs_sim_replay !== 'boolean') {
    throw new Error('Invalid immune memory policy');
  }
  return { auto_min_success, false_positive_demote, idle_dormant_d, auto_needs_sim_replay };
}

export const ledgerPath = (stateRoot: string) => join(agentHome(stateRoot, 'guardian'), 'immune', 'memory.jsonl');

export function recordMemory(row: MemoryRow, stateRoot = effectiveInstanceRoot()): void {
  // Compare the latest graded case by signature and evidence. Repeated pulses must not
  // rewrite unchanged evidence; distinct receipts still count as new outcomes.
  if (row.kind === 't-memory' && row.body.grade) {
    const previous = readMemory(stateRoot).reverse().find(candidate =>
      candidate.kind === row.kind && candidate.key === row.key && candidate.body.eventId === row.body.eventId);
    if (previous?.at === row.at && isDeepStrictEqual(previous.body, row.body)) return;
  }
  const line = JSON.stringify(row);
  const path = ledgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${line}\n`, { mode: 0o600, flush: true });
}

function readLedger(stateRoot: string): MemoryRow[] {
  return (readIfPresent(ledgerPath(stateRoot)) ?? '').split('\n').filter(line => line.trim())
    .map(line => JSON.parse(line) as MemoryRow);
}

function invalidationCutoffs(rows: readonly MemoryRow[]): Map<string, number> {
  // An invalidation withdraws the evidence that preceded it. A later receipt is
  // independent evidence and must be available for the next guardian recall.
  const maxInvalidAt = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === 'invalidation') maxInvalidAt.set(row.key, i);
  }
  let changed: boolean;
  do {
    changed = false;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.kind === 'invalidation' || row.body.type !== 'subagent-lesson' || !Array.isArray(row.body.evidence)) continue;
      let evInvalidAt = -1;
      for (const key of row.body.evidence) {
        if (typeof key === 'string') evInvalidAt = Math.max(evInvalidAt, maxInvalidAt.get(key) ?? -1);
      }
      if (evInvalidAt > i && (maxInvalidAt.get(row.key) ?? -1) < evInvalidAt) {
        maxInvalidAt.set(row.key, evInvalidAt);
        changed = true;
      }
    }
  } while (changed);
  return maxInvalidAt;
}

/** Active rows only; invalidations exclude earlier rows for a key and dependent lessons. */
export function readMemory(stateRoot = effectiveInstanceRoot()): MemoryRow[] {
  const rows = readLedger(stateRoot);
  const maxInvalidAt = invalidationCutoffs(rows);
  return rows.filter((row, i) => row.kind !== 'invalidation' && i > (maxInvalidAt.get(row.key) ?? -1));
}

/** Withdrawn treatment rows kept as dedup history so retained receipts are not re-collected. */
export function readWithdrawnMemory(stateRoot = effectiveInstanceRoot()): MemoryRow[] {
  const rows = readLedger(stateRoot);
  const maxInvalidAt = invalidationCutoffs(rows);
  return rows.filter((row, i) => row.kind === 't-memory' && i <= (maxInvalidAt.get(row.key) ?? -1));
}

/** Withdraw a key without rewriting the ledger. Repeating the request is idempotent. */
export function withdrawMemory(key: string, reason: string, stateRoot = effectiveInstanceRoot()): void {
  if (!key.trim() || !reason.trim()) throw new Error('A memory key and reason are required');
  const path = ledgerPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(`${path}.withdraw.lock`, () => {
    const rows = readLedger(stateRoot);
    let lastRowIndex = -1;
    let lastInvalidIndex = -1;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      if (row.key !== key) continue;
      if (row.kind === 'invalidation') lastInvalidIndex = i;
      else lastRowIndex = i;
    }
    if (lastRowIndex === -1) throw new Error(`Unknown immune memory key: ${key}`);
    if (lastRowIndex < lastInvalidIndex) return;
    recordMemory({ kind: 'invalidation', key, at: new Date().toISOString(), body: { reason } }, stateRoot);
  }, { breakDeadHolder: true });
}

export type ReResolveReason = 'new edge' | 'hidden prerequisite' | 'core misjudged';

/** Convert a re-resolution finding to an append-only edge-pattern memory. */
export function rememberReResolve(input: { path: string; reason: ReResolveReason; suggestion: string; at: string }): MemoryRow {
  if (!input.path.trim() || !input.suggestion.trim() || !Number.isFinite(Date.parse(input.at)) ||
      !(['new edge', 'hidden prerequisite', 'core misjudged'] as readonly string[]).includes(input.reason)) {
    throw new Error('Invalid re-resolve memory');
  }
  return { kind: 'b-memory', key: `edge-pattern:${input.path}`, at: input.at,
    body: { type: 'edge-pattern', path: input.path, reason: input.reason, suggestion: input.suggestion } };
}

/** Persist a re-resolution finding in the selected instance's immune ledger. */
export function recordReResolve(input: Parameters<typeof rememberReResolve>[0], stateRoot = effectiveInstanceRoot()): MemoryRow {
  const row = rememberReResolve(input);
  recordMemory(row, stateRoot);
  return row;
}

/** Return learned suggestions only for explicitly matching paths. */
export function suggestReResolveEdges(paths: readonly string[], rows: readonly MemoryRow[]): string[] {
  const found = new Set<string>();
  for (const row of rows) {
    if (row.kind !== 'b-memory' || row.body.type !== 'edge-pattern' ||
        typeof row.body.path !== 'string' || !paths.includes(row.body.path) ||
        typeof row.body.suggestion !== 'string' || !row.body.suggestion.trim()) continue;
    found.add(row.body.suggestion);
  }
  return [...found];
}

/** One affinity-maturation step of a B-memory antibody lineage. */
export interface MaturationStep {
  stage: number;
  goalId: string;
  previousGoalId: string;
  at: string;
  failureEvidence: ReadonlyArray<{ eventId: string; at: string; evidence: string }>;
}

const validAntibody = (row: MemoryRow) => typeof row.body.goalId === 'string' && !!row.body.goalId && Number.isFinite(Date.parse(row.at));

/** Latest state per antibody goal; an open and a landed row at the same time resolve to open. */
export function currentAntibodies(rows: readonly MemoryRow[]): MemoryRow[] {
  const states = new Map<string, MemoryRow>();
  for (const memory of rows) {
    if (!validAntibody(memory)) throw new Error('Invalid antibody memory');
    const goalId = memory.body.goalId as string;
    const previous = states.get(goalId);
    if (!previous || Date.parse(memory.at) > Date.parse(previous.at) || (Date.parse(memory.at) === Date.parse(previous.at) && memory.body.status === 'open')) states.set(goalId, memory);
  }
  return [...states.values()];
}

/**
 * B-memory rows for a signature. Without an exact match, a mutated antigen (same zone and antigen,
 * different cause) inherits the latest landed antibody of that antigen when no variant is still open.
 */
export function antibodyLineage(signature: AntigenSignature, rows: readonly MemoryRow[]): { current: MemoryRow[]; variantOf?: string } {
  const key = signatureKey(signature);
  const bRows = rows.filter(row => row.kind === 'b-memory');
  const exact = bRows.filter(row => row.key === key);
  if (exact.length) return { current: currentAntibodies(exact) };
  const variants = bRows.filter(row => {
    const stored = row.body.signature as Partial<AntigenSignature> | undefined;
    return stored?.zone === signature.zone && stored.antigen === signature.antigen && validAntibody(row);
  });
  const current = currentAntibodies(variants);
  if (current.some(row => row.body.status === 'open')) return { current: [] };
  const landed = current.filter(row => row.body.status === 'landed').sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  return landed ? { current: [landed], variantOf: landed.key } : { current: [] };
}

/** Row recorded when an antibody fleet goal lands. */
export function landAntibody(row: MemoryRow, at: string): MemoryRow {
  return { ...row, at, body: { ...row.body, status: 'landed' } };
}

export function maturationHistory(row: MemoryRow): MaturationStep[] {
  return Array.isArray(row.body.history) ? row.body.history as MaturationStep[] : [];
}

export interface TreatmentOutcome {
  /** Stable treatment event ID. Replaying a receipt does not count it twice. */
  eventId: string;
  at: string;
  result: 'success' | 'failure' | 'undo' | 'false-positive';
}

export interface MemorySeed {
  signature: AntigenSignature;
  reason: string;
  treatment: Omit<Treatment, 'grade'>;
  simReplaySha?: string;
}

export function rememberTreatment(seed: MemorySeed, outcome: TreatmentOutcome & { result: 'success' }): MemoryRow {
  return {
    kind: 't-memory', key: signatureKey(seed.signature), at: outcome.at,
    body: { ...outcome, ...seed },
  };
}

/** Produce an outcome row for recordMemory. Folding outcomes preserves concurrent feedback. */
export function reinforce(key: string, outcome: TreatmentOutcome, treatment?: MemorySeed['treatment']): MemoryRow {
  const { at, eventId, result } = outcome;
  return { kind: 't-memory', key, at, body: { eventId, result, ...(treatment && { treatment }) } };
}

/** A treatment receipt delivered from a fleet case ledger. Supply a globally
 *  unique eventId when separate receipts can share the same treatment facts. */
export interface CaseTreatmentEvent {
  signature: AntigenSignature;
  treatment: MemorySeed['treatment'];
  outcome: TreatmentOutcome['result'];
  at: string;
  eventId?: string;
  reason?: string;
  simReplaySha?: string;
}

/** Queue patrol treatment receipts are carried in case metadata. */
export function readQueueTreatmentEvents(stateRoot: string): CaseTreatmentEvent[] {
  return readCases(stateRoot, 'immune-queue').flatMap(({ id, meta }) => {
    const { signature, treatment, outcome, at, eventId, reason, simReplaySha } = meta as Partial<CaseTreatmentEvent>;
    if (signature?.zone !== 'queue' ||
        typeof signature.antigen !== 'string' || typeof signature.cause !== 'string' || typeof signature.target !== 'string' ||
        typeof treatment?.action !== 'string' || typeof treatment.target !== 'string' || typeof treatment.undo !== 'string' ||
        typeof at !== 'string' ||
        (outcome !== 'success' && outcome !== 'failure' && outcome !== 'undo' && outcome !== 'false-positive')) return [];
    return [{
      signature, treatment, outcome, at,
      eventId: id.includes(':failure:') ? id : typeof eventId === 'string' ? eventId : undefined,
      reason: typeof reason === 'string' ? reason : undefined,
      simReplaySha: typeof simReplaySha === 'string' ? simReplaySha : undefined,
    }];
  });
}

// Older queue failures used the source ID in memory even though their case ID was timestamped.
// Normalize on read so a later success cannot collide, without rewriting the append-only ledger.
function occurrenceId(row: MemoryRow): unknown {
  const id = row.body.eventId;
  return row.body.result === 'failure' && typeof id === 'string' && id.startsWith('queue:') && !id.includes(':failure:')
    ? `${id}:failure:${row.at}` : id;
}

/** Return only the rows the guardian must append. Retried batches can include
 *  events that were committed before an interrupted pulse. */
export function convergeEvents(
  events: readonly CaseTreatmentEvent[],
  existing: readonly MemoryRow[],
  withdrawn: readonly MemoryRow[] = [],
): MemoryRow[] {
  const identity = (key: string, id: unknown) => JSON.stringify([key, id]);
  const seen = new Set(
    [...existing, ...withdrawn]
      .filter(row => row.kind === 't-memory')
      .map(row => identity(row.key, occurrenceId(row))),
  );
  const pending: MemoryRow[] = [];
  for (const event of events) {
    const { signature, treatment, outcome, at, reason = '', simReplaySha } = event;
    const key = signatureKey(signature);
    const eventId = event.eventId || JSON.stringify([
      key, signature.target, treatment.action, treatment.target, treatment.undo, outcome, at,
    ]);
    const id = identity(key, eventId);
    if (seen.has(id) || !Number.isFinite(Date.parse(at))) continue;
    seen.add(id);
    pending.push(outcome === 'success'
      ? rememberTreatment({ signature, treatment, reason, simReplaySha }, { at, eventId, result: outcome })
      : reinforce(key, { at, eventId, result: outcome }, treatment));
  }
  return pending;
}

export interface TMemoryRow extends MemoryRow {
  kind: 't-memory';
  body: Record<string, unknown> & MemorySeed & {
    attempts: number;
    successRate: number;
    falsePositives: number;
    lastSuccess: string;
    grade: TreatmentGrade;
    dormant: boolean;
  };
}

export type Recall =
  | { kind: 'hit' | 'partial'; row: TMemoryRow }
  | { kind: 'miss' };

const DAY_MS = 24 * 60 * 60 * 1_000;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;

function gradeMemory(
  memory: { dormant: boolean; falsePositives: number; successRate: number; simReplaySha?: string },
  lastResult: TreatmentOutcome['result'],
  policy: MemoryPolicy,
): TreatmentGrade {
  if (memory.dormant || memory.falsePositives >= policy.false_positive_demote) return 'signal-only';
  // A false policy flag disables automatic replay. The verification requirement is unconditional.
  if (policy.auto_needs_sim_replay && SHA.test(memory.simReplaySha ?? '') &&
      memory.successRate >= policy.auto_min_success && lastResult === 'success') return 'auto';
  return 'owner-confirm';
}

function summarizeTreatment(events: readonly MemoryRow[], policy: MemoryPolicy, now: number): TMemoryRow | undefined {
  const first = events.find(row => row.body.signature && row.body.result === 'success' &&
    typeof row.body.eventId === 'string' && row.body.eventId && Number.isFinite(Date.parse(row.at)));
  if (!first) return undefined;
  const { signature, reason, treatment } = first.body as unknown as MemorySeed;
  if (signatureKey(signature) !== first.key || !treatment?.action || !treatment?.undo) {
    throw new Error(`Invalid T-memory seed for ${first.key}`);
  }
  const seen = new Set<string>();
  let successes = 0;
  let falsePositives = 0;
  let lastSuccess = first.at;
  let latest = first;
  let simReplaySha: string | undefined;
  let lastVerified = -Infinity;
  for (const row of events) {
    const { result } = row.body;
    const eventId = occurrenceId(row);
    if (typeof eventId !== 'string' || !eventId || seen.has(eventId) || !Number.isFinite(Date.parse(row.at))) continue;
    if (result !== 'success' && result !== 'failure' && result !== 'undo' && result !== 'false-positive') continue;
    seen.add(eventId);
    // Equal timestamps are not an ordering guarantee: negative evidence wins.
    if (Date.parse(row.at) > Date.parse(latest.at) ||
        (Date.parse(row.at) === Date.parse(latest.at) && result !== 'success')) latest = row;
    if (result === 'success') {
      successes++;
      if (Date.parse(row.at) >= Date.parse(lastSuccess)) lastSuccess = row.at;
      const sha = row.body.simReplaySha;
      if (typeof sha === 'string' && SHA.test(sha) && Date.parse(row.at) >= lastVerified) {
        simReplaySha = sha;
        lastVerified = Date.parse(row.at);
      }
    }
    if (result === 'false-positive') falsePositives++;
  }
  if (!successes) return undefined;
  const body = {
    signature, reason, treatment, simReplaySha, attempts: seen.size, successRate: successes / seen.size, falsePositives, lastSuccess,
    dormant: now - Date.parse(latest.at) >= policy.idle_dormant_d * DAY_MS,
  };
  return { kind: 't-memory', key: first.key, at: latest.at,
    body: { ...body, grade: gradeMemory(body, latest.body.result as TreatmentOutcome['result'], policy) } };
}

/** Grade each new receipt against its treatment history at the time of the pulse. */
export function gradeTreatmentRows(
  pending: readonly MemoryRow[], existing: readonly MemoryRow[], policy: MemoryPolicy, now: number,
): MemoryRow[] {
  const history = [...existing];
  return pending.map(row => {
    history.push(row);
    const rows = history.filter(candidate => candidate.kind === 't-memory' && candidate.key === row.key);
    const identity = treatmentIdentity(row);
    const summary = summarizeTreatment(treatmentGroups(rows).get(identity) ?? [], policy, now);
    return summary ? { ...row, body: { ...row.body, grade: summary.body.grade } } : row;
  });
}

const gradeRank: Record<TreatmentGrade, number> = { auto: 2, 'owner-confirm': 1, 'signal-only': 0 };

function compareMemories(a: TMemoryRow, b: TMemoryRow): number {
  return gradeRank[b.body.grade] - gradeRank[a.body.grade] ||
    b.body.successRate - a.body.successRate || Date.parse(b.body.lastSuccess) - Date.parse(a.body.lastSuccess) ||
    a.key.localeCompare(b.key);
}

function treatmentIdentity(row: MemoryRow): string {
  const treatment = row.body.treatment as MemorySeed['treatment'] | undefined;
  return treatment ? JSON.stringify([treatment.action, treatment.undo]) : '';
}

function treatmentGroups(events: readonly MemoryRow[]): Map<string, readonly MemoryRow[]> {
  const groups = new Map<string, MemoryRow[]>();
  for (const row of events) {
    const identity = treatmentIdentity(row);
    if (!identity) continue;
    const group = groups.get(identity);
    if (group) group.push(row);
    else groups.set(identity, [row]);
  }

  // Old receipts lack a treatment. Attribute them only when there is one possible match.
  if (groups.size === 1) {
    const [identity] = groups.keys();
    return new Map([[identity, events]]);
  }
  return groups;
}

function summarize(events: readonly MemoryRow[], policy: MemoryPolicy, now: number): TMemoryRow | undefined {
  const groups = treatmentGroups(events).values();
  const candidates: TMemoryRow[] = [];
  for (const group of groups) {
    const row = summarizeTreatment(group, policy, now);
    if (row && !row.body.dormant) candidates.push(row);
  }
  return candidates.sort(compareMemories)[0];
}

function treatmentsByKey(rows: readonly MemoryRow[]) {
  const byKey = new Map<string, MemoryRow[]>();
  for (const row of rows) {
    if (row.kind !== 't-memory') continue;
    const events = byKey.get(row.key);
    if (events) events.push(row);
    else byKey.set(row.key, [row]);
  }

  return byKey;
}

/** Audit each dormant interval once. Keep receipts for deduplication and
 * recurrence. A cleanup row must never count as treatment activity. */
export function pruneDormantTreatments(rows: readonly MemoryRow[], policy: MemoryPolicy, now: number): MemoryRow[] {
  const interval = (key: string, identity: string, lastActivity: unknown) =>
    JSON.stringify([key, identity, lastActivity]);
  const recorded = new Set(rows.filter(row => row.kind === 't-prune')
    .map(row => interval(row.key, treatmentIdentity(row), row.body.lastActivity)));
  const pending: MemoryRow[] = [];
  for (const [key, events] of treatmentsByKey(rows)) {
    for (const [identity, group] of treatmentGroups(events)) {
      const summary = summarizeTreatment(group, policy, now);
      if (!summary?.body.dormant || recorded.has(interval(key, identity, summary.at))) continue;
      pending.push({
        kind: 't-prune', key, at: new Date(now).toISOString(),
        body: { treatment: summary.body.treatment, lastActivity: summary.at, reason: 'idle',
          idleDays: policy.idle_dormant_d },
      });
    }
  }
  return pending;
}

/**
 * Match by zone, antigen and cause. The stored target is historical evidence.
 * Consumers bind a treatment to the current target and run the Treg guard.
 */
export function recall(signature: AntigenSignature, rows: readonly MemoryRow[], policy: MemoryPolicy, now: number): Recall {
  const byKey = treatmentsByKey(rows);
  const hit = summarize(byKey.get(signatureKey(signature)) ?? [], policy, now);
  if (hit) return { kind: 'hit', row: hit };

  const candidates: TMemoryRow[] = [];
  for (const events of byKey.values()) {
    const row = summarize(events, policy, now);
    if (!row) continue;
    const stored = row.body.signature;
    if (stored.zone === signature.zone && stored.antigen === signature.antigen && stored.cause !== signature.cause) candidates.push(row);
  }
  candidates.sort(compareMemories);
  return candidates[0] ? { kind: 'partial', row: candidates[0] } : { kind: 'miss' };
}

/** Read and grade current memory for the patrol's recall node. */
export function recallForSignature(
  signature: AntigenSignature, stateRoot = effectiveInstanceRoot(), now = Date.now(),
): Recall {
  return recall(signature, readMemory(stateRoot), loadMemoryPolicy(), now);
}
