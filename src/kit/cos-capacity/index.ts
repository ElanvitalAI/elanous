import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

const POLICY = resolve(import.meta.dir, '../../../graphs/policies/cos-capacity.yaml');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function clamp(value: unknown, max: number, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`COS capacity: invalid ${name}`);
  return Math.max(0, Math.min(max, value));
}

interface Grade {
  id: string;
  match: string;
  budget: number | 'unlimited';
  wake: 'now' | 'batch' | 'never';
}

export function loadCosCapacity(file = POLICY) {
  const raw = parse(readFileSync(file, 'utf8'));
  if (raw?.apiVersion !== 'elanous/cos-capacity@1') throw new Error('Invalid COS capacity policy version');
  const limit = (value: unknown, name: string) => value === 'unlimited'
    ? Infinity : Math.floor(clamp(value, Number.MAX_SAFE_INTEGER, name));
  const budget = {
    op_items_per_hour_max: limit(raw.budget.op_items_per_hour_max, 'items'),
    op_wakes_per_hour_max: limit(raw.budget.op_wakes_per_hour_max, 'wakes'),
    think_minutes_reserved_per_hour: clamp(raw.budget.think_minutes_reserved_per_hour, 60, 'reserved minutes'),
    op_inbound_per_hour_max: limit(raw.budget.op_inbound_per_hour_max, 'inbound'),
    mail_trigger_turn_ratio_max: clamp(raw.budget.mail_trigger_turn_ratio_max, 1, 'mail turn ratio'),
  };
  const grades = (raw.grades as Grade[]).map(grade => ({
    ...grade, matches: grade.match.split('|'), limit: limit(grade.budget, grade.id),
  }));
  const senders = new Map(Object.entries(raw.senders).map(([sender, value]) => [sender, limit(value, sender)]));
  return {
    budget, grades, senders,
    overBudget: raw.over_budget as ('fold' | 'defer' | 'direct-to-owner')[],
    requireDraft: raw.summary.require_prescription_draft === true,
    dedupeKeys: raw.dedupe.keys as ('msg_id' | 'incident_key' | 'family')[],
    dedupeMs: clamp(raw.dedupe.window_min, Number.MAX_SAFE_INTEGER / MINUTE, 'dedupe window') * MINUTE,
    inspector: {
      ownerWindowMs: clamp(raw.inspector.owner_window_min, 60, 'owner window') * MINUTE,
      ownerMax: limit(raw.inspector.owner_max, 'owner max'),
      narrowAt: limit(raw.inspector.narrow_at, 'narrow threshold'),
      stopAt: limit(raw.inspector.stop_at, 'stop threshold'),
      crownSlaMs: clamp(raw.inspector.crown_sla_min, 60, 'crown SLA') * MINUTE,
    },
  };
}

export interface IntakeInput {
  id: string;
  at: number;
  source: 'mail' | 'incident' | 'bus' | 'detection' | 'surface' | 'self-wake';
  sender: string;
  kind: string;
  body: string;
  /** Explicit owner supplied by a producer that already owns the incident (for example, OP readback). */
  owner?: string;
  msg_id?: string;
  incident_key?: string;
  /** Explicit false means an informational incident notice, not a request to resolve. */
  actionRequired?: boolean;
  /** Owner explicitly known by the incident ledger, used only without a liaison mapping. */
  incidentOwner?: string;
  family?: string;
  stage?: string;
  summary?: boolean;
  draft?: { owner: string; due: number; verify: string };
  prescription?: string;
}

export interface IntakeRow extends Omit<IntakeInput, 'owner'> {
  decidedAt: number;
  decision: 'op' | 'fold' | 'defer' | 'direct' | 'reject';
  grade: string;
  owner: string | null;
  'forwarded-from': 'OP';
  reason: string;
  wake: boolean;
  due?: number;
  related?: string;
  intervention?: 'narrow' | 'stop';
}

type CapacityLiaisonMap = {
  readonly events: readonly { readonly match: RegExp; readonly owner: string }[];
  readonly kpiTree: { readonly stages: readonly { readonly stage: string; readonly kpi: string; readonly owner: string }[] };
  readonly actors: ReadonlyMap<string, { readonly slaMin: number }>;
};

export function deriveOwner(map: CapacityLiaisonMap, row: IntakeInput): string | null {
  if (row.owner === 'OP') return 'OP';
  const event = map.events.find(e => e.match.test(row.incident_key ?? row.kind)) ?? null;
  const stage = map.kpiTree.stages.find(stage => stage.stage === row.stage || stage.kpi === row.stage);
  const owner = stage?.owner || event?.owner;
  return owner && owner !== 'OP' && map.actors.has(owner) ? owner : null;
}

/** Source-neutral event presented to the OP subscriber. */
export interface IntakeEvent {
  source: 'mail' | 'incident' | 'wake' | 'bus' | 'surface';
  sender: string;
  recipient: string;
  key: Readonly<Pick<IntakeInput, 'msg_id' | 'incident_key' | 'family'>>;
  kind: string;
  at: number;
  ref: {
    owner?: string | null;
    ownerSlaMs?: number;
    summary?: boolean;
    draft?: IntakeInput['draft'];
    prescription?: string;
  };
}

type CapacityPolicy = ReturnType<typeof loadCosCapacity>;
type WindowState = readonly Pick<IntakeRow,
  'id' | 'decidedAt' | 'sender' | 'prescription' | 'summary' | 'family' |
  'msg_id' | 'incident_key' | 'owner' | 'grade' | 'decision' | 'wake'>[];
type Decision = Pick<IntakeRow, 'decision' | 'grade' | 'owner' | 'reason'>;
type Evaluation = Decision & Pick<IntakeRow, 'wake' | 'due' | 'related' | 'intervention'>;

function matchGrade(kind: string, policy: CapacityPolicy) {
  return policy.grades.find(grade => grade.matches.includes(kind) || grade.matches.includes('*'))!;
}

/** Pure admission policy. The caller supplies the event clock and resolved routing metadata. */
export function decideIntake(row: IntakeEvent, windowState: WindowState, policy: CapacityPolicy): Decision {
  const { decision, grade, owner, reason } = evaluateIntake(row, windowState, policy);
  return { decision, grade, owner, reason };
}

function evaluateIntake(input: IntakeEvent, past: WindowState, policy: CapacityPolicy): Evaluation {
  const now = input.at;
  const grade = matchGrade(input.kind, policy);
  const owner = input.ref.owner ?? null;
  const row: Evaluation = { decision: 'direct', grade: grade.id, owner, reason: 'over-budget', wake: false };
  const recent = past.filter(item => item.decidedAt <= now && now - item.decidedAt < HOUR);
  const attempts = recent.filter(item => item.sender === input.sender &&
    (input.ref.prescription ? item.prescription === input.ref.prescription
      : input.ref.summary && input.key.family ? item.summary && item.family === input.key.family
      : owner && item.owner === owner && now - item.decidedAt < policy.inspector.ownerWindowMs));
  const attempt = attempts.length + 1;
  const repeats = Boolean(input.ref.prescription || (input.ref.summary && input.key.family))
    || (input.source !== 'incident' && attempts.length >= policy.inspector.ownerMax);
  const duplicate = past.find(item => item.decidedAt <= now && now - item.decidedAt < policy.dedupeMs &&
    (grade.id !== 'crown' || (item.grade === 'crown' && item.decision === 'op')) &&
    policy.dedupeKeys.some(key => (grade.id !== 'crown' || key !== 'family') && input.key[key] && item[key] === input.key[key]));
  const op = recent.filter(item => item.decision === 'op');
  const wakeCount = op.filter(item => item.wake).length;
  const crown = grade.id === 'crown';
  const firstClass = grade.id === 'first-class';
  const draft = input.ref.draft;
  const senderLimit = policy.senders.get(input.sender) ?? policy.senders.get('default') ?? 0;
  if (crown && !duplicate) {
    Object.assign(row, { decision: 'op', owner: input.recipient, reason: 'crown', wake: true });
  } else if (!crown && repeats && attempt >= policy.inspector.stopAt) {
    Object.assign(row, { decision: 'reject', reason: 'inspector-stop' });
    if (attempt === policy.inspector.stopAt) row.intervention = 'stop';
  } else if (duplicate && policy.overBudget.includes('fold')) {
    Object.assign(row, { decision: 'fold', reason: 'duplicate', related: duplicate.id });
  } else if (input.ref.summary && policy.requireDraft && !(draft?.owner.trim() && draft.verify.trim() && Number.isFinite(draft.due))) {
    Object.assign(row, { decision: 'reject', reason: 'no-draft' });
  } else if (input.source === 'wake' && wakeCount < policy.budget.op_wakes_per_hour_max
    && op.length < policy.budget.op_items_per_hour_max && (!repeats || attempt < policy.inspector.narrowAt)) {
    Object.assign(row, { decision: 'op', owner: input.recipient, reason: 'wake-within-budget', wake: true });
  } else if ((firstClass || (owner && input.ref.summary)) && op.length < policy.budget.op_items_per_hour_max
    && op.filter(item => item.grade === grade.id).length < grade.limit
    && op.filter(item => item.grade !== 'crown' && item.sender === input.sender).length < senderLimit
    && (firstClass || now % HOUR < HOUR - policy.budget.think_minutes_reserved_per_hour * MINUTE)
    && (!repeats || attempt < policy.inspector.narrowAt)) {
    Object.assign(row, { decision: 'op', owner: input.recipient, reason: 'within-budget',
      wake: grade.wake !== 'never' && wakeCount < policy.budget.op_wakes_per_hour_max });
  } else if (owner === 'OP') {
    Object.assign(row, { decision: 'op', owner: 'OP', reason: 'incident-owner', wake: false });
  } else if (!owner) {
    row.owner = 'ORG-SENSOR';
    row.reason = 'ownerless';
    row.due = input.ref.ownerSlaMs === undefined ? undefined : now + input.ref.ownerSlaMs;
  } else if (grade.limit > 0 && input.ref.summary && policy.overBudget.includes('defer')) {
    row.decision = 'defer';
    row.due = now + HOUR;
  } else {
    row.due = input.ref.ownerSlaMs === undefined ? undefined : now + input.ref.ownerSlaMs;
  }
  if (!crown && repeats && attempt === policy.inspector.narrowAt) row.intervention = 'narrow';
  return row;
}

export function intakeLedgerRow(
  input: IntakeInput, history: readonly IntakeRow[], map: CapacityLiaisonMap,
  now: number, policy = loadCosCapacity(),
): IntakeRow {
  const owner = deriveOwner(map, input) ?? (input.source === 'incident' && input.incidentOwner === 'OP' ? 'OP' : null);
  const ownerSla = owner === 'OP' ? undefined : map.actors.get(owner ?? 'ORG-SENSOR')?.slaMin;
  const evaluation = evaluateIntake({
    source: input.source === 'self-wake' ? 'wake' : input.source === 'detection' ? 'bus' : input.source,
    sender: input.sender,
    recipient: 'OP',
    key: { msg_id: input.msg_id, incident_key: input.incident_key, family: input.family },
    kind: input.kind,
    at: now,
    ref: {
      owner,
      ownerSlaMs: ownerSla === undefined || (owner !== null && input.source === 'incident' && input.actionRequired === false) ? undefined : ownerSla * MINUTE,
      summary: input.summary,
      draft: input.draft,
      prescription: input.prescription,
    },
  }, history, policy);
  // Preserve the existing explicit-owner routing contract while incident-ledger ownership
  // uses the normal OP intake classification. Dedupe and inspector decisions still win.
  if (input.owner === 'OP' && evaluation.reason === 'incident-owner') {
    evaluation.decision = 'direct';
  }
  return {
    ...input, ...evaluation, decidedAt: now, 'forwarded-from': 'OP',
    due: evaluation.reason === 'crown' ? input.at + policy.inspector.crownSlaMs : evaluation.due,
  };
}

export interface IntakeReceipt {
  id: string;
  deliveredAt?: number;
  respondedAt?: number;
  closedAt?: number;
  handledAt?: number;
  activeStepDue?: number;
}

export function inspectIntake(
  rows: readonly IntakeRow[], receipts: readonly IntakeReceipt[], now: number,
): { id: string; reason: 'crown-late' | 'owner-sla' | 'sensor-response' | 'runaway'; body: string }[] {
  const byId = new Map(receipts.map(receipt => [receipt.id, receipt]));
  const cards: ReturnType<typeof inspectIntake> = [];
  for (const row of rows) {
    const receipt = byId.get(row.id);
    if (row.due !== undefined && now >= row.due) {
      if (row.decision === 'op' && row.grade === 'crown' && !(receipt?.deliveredAt !== undefined && receipt.deliveredAt <= row.due)) {
        cards.push({ id: row.id, reason: 'crown-late', body: `Crown message ${row.id} missed its delivery deadline.` });
      }
      if (row.decision === 'direct' && row.reason === 'ownerless' && row.actionRequired === false && !((receipt?.respondedAt !== undefined && receipt.respondedAt <= row.due) || (receipt?.handledAt !== undefined && receipt.handledAt <= row.due))) {
        cards.push({ id: row.id, reason: 'sensor-response', body: `${row.owner} missed the response deadline for ${row.id}: ${row.body}` });
      }
      const firstResponse = row.owner === 'ORG-SENSOR';
      // Live callers include handledAt even if no valid response exists. Older callers
      // provided deliveredAt as their first-response evidence.
      const met = firstResponse
        ? (receipt?.handledAt !== undefined && receipt.handledAt >= row.decidedAt && receipt.handledAt <= row.due)
          || (receipt !== undefined && !('handledAt' in receipt) && receipt.deliveredAt !== undefined && receipt.deliveredAt >= row.decidedAt && receipt.deliveredAt <= row.due)
        : receipt?.closedAt !== undefined && receipt.closedAt <= row.due;
      const deferredByRunningStep = receipt?.activeStepDue !== undefined && now < receipt.activeStepDue;
      if (row.decision === 'direct' && row.actionRequired !== false && !met && !deferredByRunningStep) {
        cards.push({ id: row.id, reason: 'owner-sla', body: firstResponse
          ? `${row.owner} missed the first-response deadline for ${row.id}: ${row.body}`
          : `${row.owner} missed the resolution deadline for ${row.id}: ${row.body}` });
      }
    }
    if (row.intervention === 'stop') {
      cards.push({ id: row.id, reason: 'runaway', body: `COS stopped repeated intake from ${row.sender}: ${row.body}` });
    }
  }
  return cards.sort((a, b) => Number(a.reason === 'runaway') - Number(b.reason === 'runaway'));
}

export function intakeKpis(rows: readonly IntakeRow[]) {
  const accounted = rows.filter(row => ['op', 'fold', 'defer', 'direct', 'reject'].includes(row.decision));
  const outsideOp = accounted.filter(row => row.decision !== 'op');
  return {
    op_items_per_hour: accounted.length - outsideOp.length,
    op_wakes_per_hour: accounted.filter(row => row.wake).length,
    direct_to_owner_ratio: outsideOp.length ? outsideOp.filter(row => row.decision === 'direct' && row.reason !== 'ownerless').length / outsideOp.length : 0,
    dropped: rows.length - accounted.length,
    rejected_no_draft: accounted.filter(row => row.reason === 'no-draft').length,
  };
}
