// kit/work-pull/block-question — QA-BLOCK-QUESTION-STRUCTURED (0.4.2 P1):
// Structured block question cause · dependency target · decision owner · distinct closure states
// (unanswered · closed-answered · closed-unanswered · unknown for legacy missing fields).
import type { CellBlockRow } from '../../steward/space/cell-block.js';

/** Structured cause categories (legacy missing/invalid → 'unknown', never lumped into 'other'). */
export type BlockQuestionCause =
  | 'spec-ambiguity'
  | 'approval-required'
  | 'dependency-wait'
  | 'ownership-conflict'
  | 'runner-status'
  | 'receipt-verdict'
  | 'infra-env'
  | 'other'
  | 'unknown';

/** Distinguishes answered closure (BLOCK-CLOCK-CLOSE-ANSWERED / BLOCK-AUTO-ANSWER) from unanswered clock/cell closure. */
export type BlockCloseStatus = 'closed-answered' | 'closed-unanswered';

/** Projected lifecycle state of a block question (legacy ambiguous resume → 'unknown'). */
export type BlockQuestionState = 'unanswered' | 'closed-answered' | 'closed-unanswered' | 'unknown';

/** Structured query view of a block question projected from cell-blocks.jsonl. */
export interface BlockQuestionView {
  readonly version: string;
  readonly cell: string;
  readonly at: string;
  readonly by: string;
  readonly on: string;
  readonly state: BlockQuestionState;
  readonly cause: BlockQuestionCause;
  readonly dependsOn: string;
  readonly decisionOwner: string;
  readonly nextAction: string;
  readonly closedAt?: string;
  readonly closeReason?: string;
  readonly kind?: string;
  readonly about?: string;
}

/** Normalize a structured cause field; legacy missing or invalid values map strictly to 'unknown'. */
export function normalizeBlockQuestionCause(raw: unknown): BlockQuestionCause {
  if (typeof raw !== 'string') return 'unknown';
  switch (raw.trim().toLowerCase()) {
    case 'spec-ambiguity': return 'spec-ambiguity';
    case 'approval-required': return 'approval-required';
    case 'dependency-wait': return 'dependency-wait';
    case 'ownership-conflict': return 'ownership-conflict';
    case 'runner-status': return 'runner-status';
    case 'receipt-verdict': return 'receipt-verdict';
    case 'infra-env': return 'infra-env';
    case 'other': return 'other';
    case 'unknown': return 'unknown';
    default: return 'unknown';
  }
}

/** Normalize a dependency target field; legacy missing/empty maps strictly to 'unknown'. */
export function normalizeBlockQuestionTarget(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  return !trimmed || trimmed.toLowerCase() === 'unknown' ? 'unknown' : trimmed;
}

/** Normalize a decision owner seat; legacy missing/empty maps strictly to 'unknown'. */
export function normalizeDecisionOwner(raw: unknown): string {
  if (typeof raw !== 'string') return 'unknown';
  const trimmed = raw.trim();
  return !trimmed || trimmed.toLowerCase() === 'unknown' ? 'unknown' : trimmed.toUpperCase();
}

/** Build a structured `op: 'resume'` ledger row carrying closeStatus and structured fields forward. */
export function buildResumeBlockRow(
  b: { readonly version: string; readonly cell: string; readonly on: string; readonly cause?: unknown; readonly dependsOn?: unknown; readonly decisionOwner?: unknown },
  input: { readonly at: string; readonly by: string; readonly reason: string; readonly closeStatus: BlockCloseStatus },
): CellBlockRow & { readonly op: 'resume' } {
  const cause = b.cause !== undefined ? normalizeBlockQuestionCause(b.cause) : undefined;
  const dependsOn = b.dependsOn !== undefined ? normalizeBlockQuestionTarget(b.dependsOn) : undefined;
  const decisionOwner = b.decisionOwner !== undefined ? normalizeDecisionOwner(b.decisionOwner) : undefined;
  return {
    op: 'resume',
    at: input.at,
    version: b.version,
    cell: b.cell,
    by: input.by,
    on: b.on,
    reason: input.reason,
    closeStatus: input.closeStatus,
    ...(cause !== undefined ? { cause } : {}),
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    ...(decisionOwner !== undefined ? { decisionOwner } : {}),
  };
}

/** Deterministic next-action guidance derived strictly from structured block fields. */
export function describeBlockQuestionNextAction(v: Pick<BlockQuestionView, 'cell' | 'on' | 'state' | 'cause' | 'dependsOn' | 'decisionOwner' | 'closeReason'>): string {
  const target = v.dependsOn !== 'unknown' ? v.dependsOn : v.cell;
  const decider = v.decisionOwner !== 'unknown' ? v.decisionOwner : v.on;
  if (v.state === 'unanswered') {
    if (v.cause === 'unknown' && v.dependsOn === 'unknown' && v.decisionOwner === 'unknown') {
      return `legacy block on ${v.on} (unknown structured fields) — clarify cause/dependsOn/decisionOwner or pull next cell via eln work next`;
    }
    return `await ${decider} decision on ${target} (cause: ${v.cause}) — pull next READY cell via eln work next`;
  }
  if (v.state === 'closed-answered') {
    return `closed with answer from ${decider} — re-claim ${v.cell} via eln work next and proceed`;
  }
  if (v.state === 'closed-unanswered') {
    return `closed without answer (${v.closeReason ?? 'clock-release'}) — re-check ${target} and claim ${v.cell} via eln work next`;
  }
  return `legacy close status unknown for ${v.cell} — inspect block ledger before re-claiming`;
}

function resolveCloseState(row: CellBlockRow): BlockQuestionState {
  if (row.closeStatus === 'closed-answered' || row.closeStatus === 'closed-unanswered') return row.closeStatus;
  if (row.reason === 'answered-close' || (typeof row.reason === 'string' && row.reason.startsWith('answer:'))) return 'closed-answered';
  if (row.reason === 'clock-release' || row.reason === 'cell-closed') return 'closed-unanswered';
  return 'unknown';
}

/** Project structured block question views from cell-blocks.jsonl rows.
 *  Legacy rows with missing fields deterministically project those fields as 'unknown'. */
export function projectBlockQuestions(rows: readonly CellBlockRow[], opts: { readonly version?: string } = {}): BlockQuestionView[] {
  const byKey = new Map<string, BlockQuestionView>();
  for (const row of rows) {
    if (opts.version && row.version !== opts.version) continue;
    const key = `${row.version}\u0000${row.cell}`;
    if (row.op === 'block') {
      const cause = normalizeBlockQuestionCause(row.cause);
      const dependsOn = normalizeBlockQuestionTarget(row.dependsOn);
      const decisionOwner = normalizeDecisionOwner(row.decisionOwner);
      const base: Omit<BlockQuestionView, 'nextAction'> = {
        version: row.version,
        cell: row.cell,
        at: row.at,
        by: row.by,
        on: row.on,
        state: 'unanswered',
        cause,
        dependsOn,
        decisionOwner,
        ...(row.kind ? { kind: row.kind } : {}),
        ...(row.about ? { about: row.about } : {}),
      };
      byKey.set(key, { ...base, nextAction: describeBlockQuestionNextAction(base) });
    } else {
      const prev = byKey.get(key);
      const state = resolveCloseState(row);
      const cause = row.cause !== undefined ? normalizeBlockQuestionCause(row.cause) : (prev?.cause ?? 'unknown');
      const dependsOn = row.dependsOn !== undefined ? normalizeBlockQuestionTarget(row.dependsOn) : (prev?.dependsOn ?? 'unknown');
      const decisionOwner = row.decisionOwner !== undefined ? normalizeDecisionOwner(row.decisionOwner) : (prev?.decisionOwner ?? 'unknown');
      const base: Omit<BlockQuestionView, 'nextAction'> = {
        version: row.version,
        cell: row.cell,
        at: prev?.at ?? row.at,
        by: prev?.by ?? row.by,
        on: prev?.on ?? row.on,
        state,
        cause,
        dependsOn,
        decisionOwner,
        closedAt: row.at,
        ...(row.reason ? { closeReason: row.reason } : {}),
        ...(prev?.kind ? { kind: prev.kind } : {}),
        ...(prev?.about ? { about: prev.about } : {}),
      };
      byKey.set(key, { ...base, nextAction: describeBlockQuestionNextAction(base) });
    }
  }
  return [...byKey.values()];
}

/** Structured aggregate over projected block questions (by state · cause · decisionOwner). */
export function summarizeBlockQuestions(rows: readonly CellBlockRow[], opts: { readonly version?: string } = {}): {
  readonly views: readonly BlockQuestionView[];
  readonly byState: Readonly<Record<BlockQuestionState, number>>;
  readonly byCause: Readonly<Record<string, number>>;
  readonly byDecisionOwner: Readonly<Record<string, number>>;
} {
  const views = projectBlockQuestions(rows, opts);
  const byState: Record<BlockQuestionState, number> = { unanswered: 0, 'closed-answered': 0, 'closed-unanswered': 0, unknown: 0 };
  const byCause: Record<string, number> = {};
  const byDecisionOwner: Record<string, number> = {};
  for (const v of views) {
    byState[v.state] += 1;
    byCause[v.cause] = (byCause[v.cause] ?? 0) + 1;
    byDecisionOwner[v.decisionOwner] = (byDecisionOwner[v.decisionOwner] ?? 0) + 1;
  }
  return { views, byState, byCause, byDecisionOwner };
}
