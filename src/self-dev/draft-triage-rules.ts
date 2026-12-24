import { CLAIM_IDLE_HOURS, PR_LABELS, STALLED_DRAFT_HOURS } from '../github/pr-labels.js';
import { RELEASE_PATH_LABEL } from './release-path-guard.js';
import { deadlineRule, judgePinWith } from '../kit/pin-liveness/index.js';
import { draftPrSpec, type DraftPrFacts } from '../kit/pin-liveness/kinds.js';

export function draftClaimComment(owner: string, at: Date, note?: string): string {
  return `🔧 처리 중 — owner ${owner} · ${at.toISOString()}${note?.trim() ? ` · ${note.trim()}` : ''}`;
}

export function draftReleaseComment(at: Date, note?: string): string {
  return `🔧 처리 끝 — ${at.toISOString()}${note?.trim() ? ` · ${note.trim()}` : ''}`;
}

/**
 * PIN-LIVENESS-ONE — the ONE «stalled draft» predicate (decideDraft's stale-unobserved · stale-ended-run · the sweep's
 * harvest-expired), judged by the shared kit (kit/pin-liveness/kinds draftPrSpec) with the draft's own number
 * (STALLED_DRAFT_HOURS → {@link deadlineRule}, inclusive).
 * S: four call sites each wrote `Number.isFinite(h) && h >= STALLED_DRAFT_HOURS` — a private liveness rule beside the kit.
 * C: the boundary must not move: stalled at exactly 24 h and after · not before · a non-finite idle (unobserved) is never stalled.
 * Q: the callers hold idle HOURS (from updatedAt or createdAt, as each chose), not stamps — how does the kit judge them?
 * A: the idle hours become one evidence stamp `idleHours` before a 0 clock (idle min = h·3.6e6/6e4 — both steps monotone and
 *    exact at 24 h, so `≥ 1440 min` ⇔ `h ≥ 24`; the holders test pins the double just below 24) · non-finite = unknown =
 *    not stalled · negative = idle 0 = not stalled.
 * 세 얼굴: 관측 = the PinVerdict (state · idle min) / 판단 근거 = STALLED_DRAFT_HOURS ⊕ the caller's idle hours only /
 *          수복과 인계 = the caller's existing triage (label stalled → close, under the close cap) — this helper only judges.
 */
export function draftStalled(idleHours: number): boolean {
  if (!Number.isFinite(idleHours)) return false;
  const idleMs = Math.min(idleHours * 3_600_000, Number.MAX_VALUE);
  const pin: DraftPrFacts = { number: 0, updatedMs: 0, headCommitMs: null, claimActivityMs: null, merged: false, closed: false, ready: false };
  return judgePinWith(pin, draftPrSpec, deadlineRule(STALLED_DRAFT_HOURS * 60), idleMs).state === 'suspect';
}

/** No timestamp is an observation gap, not an expired claim. */
export function draftClaimState(draft: { labels: readonly string[]; updatedAt?: string }, now: Date): 'claimed' | 'expired' | 'unclaimed' | 'unobserved' {
  if (!draft.labels.includes('elanous:running') || draft.labels.includes('elanous:harvestable')) return 'unclaimed';
  const updated = typeof draft.updatedAt === 'string' ? Date.parse(draft.updatedAt) : NaN;
  if (!Number.isFinite(updated)) return 'unobserved';
  return (now.getTime() - updated) / 3_600_000 < CLAIM_IDLE_HOURS ? 'claimed' : 'expired';
}

/** DRAFT-CLAIM-AUTO-2-FU — 카드에 남은 claim 기록(`draftClaim.at`)이 아직 살아 있나 — `draftClaimState` 와 «같은 창»(CLAIM_IDLE_HOURS)을 쓴다. */
export function draftClaimRecordLive(at: string, now: Date): boolean {
  const updated = Date.parse(at);
  return Number.isFinite(updated) && (now.getTime() - updated) / 3_600_000 < CLAIM_IDLE_HOURS;
}

export interface DraftIntentHold {
  readonly owner: string;
  readonly reason: string;
  readonly expiresAt: string;
}

function inspectDraftIntentHold(body: string | undefined, now = new Date()): { hold?: DraftIntentHold; rejection?: string } {
  if (!body || !body.includes('<!-- elanous:draft-intent-hold')) return {};
  if (!Number.isFinite(now.getTime())) return { rejection: 'invalid-sweep-time' };
  const matches = [...body.matchAll(/<!-- elanous:draft-intent-hold ([\s\S]*?) -->/g)];
  const markerStarts = body.match(/<!-- elanous:draft-intent-hold\b/g) ?? [];
  if (matches.length !== 1 || markerStarts.length !== 1) return { rejection: 'marker-count-or-termination' };
  const raw = matches[0]![1]!;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { rejection: 'invalid-json' }; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { rejection: 'invalid-shape' };
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== 3 || !Object.hasOwn(row, 'owner') || !Object.hasOwn(row, 'reason') || !Object.hasOwn(row, 'expiresAt')) {
    return { rejection: 'invalid-fields' };
  }
  const { owner, reason, expiresAt } = row;
  if (typeof owner !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(owner)
    || typeof reason !== 'string' || !reason.trim() || reason !== reason.trim() || reason.length > 240
    || /[\r\n;=]/.test(reason) || reason.includes('-->')
    || typeof expiresAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(expiresAt)) {
    return { rejection: 'invalid-fields' };
  }
  // Compare against the one writer-defined field order. JSON.stringify(parsedObject) alone preserves
  // incoming key order and would silently accept alternate serializations or duplicate keys.
  if (JSON.stringify({ owner, reason, expiresAt }) !== raw) return { rejection: 'noncanonical-json' };
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || new Date(expiry).toISOString() !== expiresAt) return { rejection: 'invalid-expiry' };
  if (expiry <= now.getTime()) return { rejection: 'expired' };
  return { hold: { owner, reason: reason.trim(), expiresAt } };
}

/** Only one canonical, complete, unexpired body marker is a hold; malformed or ambiguous markers fail open to normal triage. */
export function parseDraftIntentHold(body: string | undefined, now = new Date()): DraftIntentHold | undefined {
  return inspectDraftIntentHold(body, now).hold;
}

/** Diagnostic for a present but rejected hold marker; absence is not an error. */
export function draftIntentHoldRejection(body: string | undefined, now = new Date()): string | undefined {
  return inspectDraftIntentHold(body, now).rejection;
}

export function draftIntentHoldReason(hold: DraftIntentHold): string {
  return `intent-hold owner=${hold.owner}; reason=${hold.reason}; expiresAt=${hold.expiresAt}`;
}

export interface DraftTriagePr {
  number: number;
  title?: string;
  branch: string;
  labels?: readonly string[];
  body?: string;
  /** Last PR update (push, label, comment); absence is not an expiry timestamp. */
  updatedAt?: string;
  mergeCommitMessage?: string;
  landingVerifiedComments?: readonly string[];
  createdAt?: string;
  mergedAt?: string;
  changedFiles?: readonly string[];
  /** Latest change to each draft file, from the draft branch's commit history. Missing is not creation time. */
  latestFileChanges?: Readonly<Record<string, string>>;
  /** Latest head commit, separate from PR updatedAt (labels/comments also update that). */
  latestCommitAt?: string;
}

export type DraftTriageNextAction = 'close-a' | 'close-b' | 'close-c' | 'harvest' | 'human';
export type DraftTriageReviewState = 'approved' | 'changes-requested' | 'commented' | 'dismissed' | 'pending' | 'unknown';
export type DraftTriageCheck = { state: 'yes' | 'no' | 'unknown'; evidence: string };
export interface DraftTriageAssessment {
  origin: string | null;
  cellId: string | null;
  cardId: string | null;
  gate: 'pass' | 'fail' | 'unknown';
  review: DraftTriageReviewState;
  cellStatus: 'green' | 'yellow' | 'red' | 'done' | 'unknown';
  nextAction: DraftTriageNextAction;
  lastFailureTail: string | null;
  missingEvidence: readonly string[];
  checks: Readonly<Record<'provenance' | 'gate' | 'review' | 'cell-complete' | 'cell-status-repository-bound' | 'replacement-landed' | 'newer-same-card' | 'idle-48h' | 'protected' | 'recent-commit' | 'running' | 'owner-confirmed', DraftTriageCheck>>;
  evidence: readonly string[];
}

export interface DraftTriageAssessmentInput {
  draft: DraftTriagePr;
  now: Date;
  runStatus?: string;
  gate?: 'pass' | 'fail';
  review?: DraftTriageReviewState;
  cellStatus?: 'green' | 'yellow' | 'red' | 'done';
  /** Repository identity attached to the cell-status observation, when available. */
  cellStatusRepository?: string;
  /** Repository targeted by this triage request. */
  targetRepository?: string;
  newerSameCellSameCard?: boolean;
  ownerConfirmed?: boolean;
  /** Explicit merged PR naming this draft as its same-cell predecessor. */
  replacement?: { number: number; evidence: string };
  /** Exact-PR terminal failure, not a failure inferred from another draft in the cell. */
  lastFailureTail?: string | null;
}

const CLOSE_PROTECTED_LABELS = new Set([
  'elanous:running', 'elanous:keep', 'elanous:release-hold', 'elanous:idea-approval',
  'elanous:harvest-claimed', RELEASE_PATH_LABEL, 'triage:land', 'triage:active',
]);
const TRIAGE_TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled', 'abandoned', 'self-implement.result final']);

/** Evidence-first recommendation. Unknown evidence always routes to a person. */
export function assessDraftTriage(input: DraftTriageAssessmentInput): DraftTriageAssessment {
  const { draft, now } = input;
  const originLabels = (draft.labels ?? []).filter((name) => /^elanous:from-[a-z0-9-]+$/.test(name));
  const origin = originLabels.length === 1 ? originLabels[0]! : null;
  const bodyLines = (draft.body ?? '').split(/\r?\n/);
  const cellMarkerLines = bodyLines.filter((line) => /^\s*칸\s*:/.test(line));
  const cellRows = bodyLines.flatMap((line) => {
    const match = /^칸:\s*([^\r\n]*)$/.exec(line);
    return match ? [match[1]!.trim()] : [];
  });
  const cellValues = new Set(cellRows);
  const cellId = cellMarkerLines.length === cellRows.length && cellRows.length > 0 && cellValues.size === 1
    && /^[A-Z][A-Z0-9-]{2,}$/.test(cellRows[0]!) ? cellRows[0]! : null;
  const cardMarkerLines = bodyLines.filter((line) => /^\s*카드\s*:/.test(line));
  const cardRows = bodyLines.flatMap((line) => {
    const match = /^카드:[ \t]*([^\r\n]+)[ \t]*$/.exec(line);
    return match ? [match[1]!.trim()] : [];
  });
  const cardId = cardMarkerLines.length === cardRows.length && cardRows.length > 0
    && cardRows.every((value) => value === cardRows[0])
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{2,}$/.test(cardRows[0]!) ? cardRows[0]! : null;
  const provenance = Boolean(origin && cellId && cardId);
  const latestCommit = Date.parse(draft.latestCommitAt ?? '');
  const clock = now.getTime();
  const ageHours = Number.isFinite(latestCommit) && Number.isFinite(clock) ? (clock - latestCommit) / 3_600_000 : NaN;
  const protectedLabel = (draft.labels ?? []).find((name) => CLOSE_PROTECTED_LABELS.has(name));
  const intentHold = parseDraftIntentHold(draft.body, now);
  const protectedState = Boolean(protectedLabel || intentHold);
  const running = input.runStatus === 'running' || input.runStatus === 'probable-running'
    || (draft.labels ?? []).includes('elanous:running');
  const cellComplete = input.cellStatus === 'green' || input.cellStatus === 'done';
  const hasCellStatusRepositoryIdentity = Boolean(input.cellStatusRepository?.trim() && input.targetRepository?.trim());
  const cellStatusRepositoryBound = hasCellStatusRepositoryIdentity
    && input.cellStatusRepository!.trim().toLowerCase() === input.targetRepository!.trim().toLowerCase();
  const releaseCutoff = Number.isFinite(clock) ? (() => {
    const date = new Date(clock);
    const cutoff = new Date(date);
    cutoff.setUTCHours(0, 30, 0, 0); // 09:30 KST
    return clock < cutoff.getTime() ? cutoff.getTime() - 86_400_000 : cutoff.getTime();
  })() : NaN;
  const recentCommit = Number.isFinite(latestCommit) && Number.isFinite(releaseCutoff) && latestCommit > releaseCutoff;
  const runNotRunning = input.runStatus !== undefined && TRIAGE_TERMINAL_RUN_STATUSES.has(input.runStatus) && !running;
  // Closing requires positive evidence that the head predates today's release cutoff.
  // Missing timestamps are unknown, so they cannot authorize a close recommendation.
  const closeEligible = provenance && !protectedState && Number.isFinite(latestCommit) && !recentCommit && runNotRunning;
  const idle48h = Number.isFinite(ageHours) && ageHours >= 48;
  let nextAction: DraftTriageNextAction = 'human';
  if (closeEligible && cellComplete && cellStatusRepositoryBound) nextAction = 'close-a';
  else if (closeEligible && input.replacement) nextAction = 'close-b';
  else if (closeEligible && idle48h && input.ownerConfirmed === true) nextAction = 'close-c';
  else if (provenance && (draft.labels ?? []).includes('elanous:harvestable') && !protectedState && runNotRunning
    && input.gate === 'pass' && input.review === 'approved') nextAction = 'harvest';

  const checks = {
    provenance: { state: provenance ? 'yes' : 'unknown', evidence: provenance ? `origin=${origin}; cell=${cellId}; card=${cardId}` : '출처·유효 칸·카드 표지가 모두 확인되지 않음' },
    gate: { state: input.gate === undefined ? 'unknown' : input.gate === 'pass' ? 'yes' : 'no', evidence: `gate=${input.gate ?? 'unknown'}` },
    review: { state: input.review === undefined || input.review === 'unknown' ? 'unknown' : input.review === 'approved' ? 'yes' : 'no', evidence: `latest exact-head review=${input.review ?? 'unknown'}` },
    'cell-complete': { state: input.cellStatus && cellStatusRepositoryBound ? (cellComplete ? 'yes' : 'no') : 'unknown', evidence: input.cellStatus ? `cell=${cellId ?? 'unknown'} status=${input.cellStatus}${cellStatusRepositoryBound ? '' : ' (저장소 귀속 미확인)'}` : `칸 상태 미관측${cellId ? ` (${cellId})` : ''}` },
    'cell-status-repository-bound': { state: cellStatusRepositoryBound ? 'yes' : hasCellStatusRepositoryIdentity ? 'no' : 'unknown', evidence: cellStatusRepositoryBound ? `칸 상태 저장소=${input.cellStatusRepository}; 대상 저장소=${input.targetRepository}` : hasCellStatusRepositoryIdentity ? `칸 상태 저장소=${input.cellStatusRepository}; 대상 저장소=${input.targetRepository} (불일치)` : '칸 상태의 대상 저장소 귀속 미확인' },
    'replacement-landed': input.replacement
      ? { state: 'yes', evidence: `merged #${input.replacement.number}: ${input.replacement.evidence}` }
      : { state: 'unknown', evidence: '현재 adapter는 같은 칸 병합 PR과 이 초안의 대체 관계를 증명하지 않음; follow-up 필요' },
    'newer-same-card': { state: input.newerSameCellSameCard === undefined ? 'unknown' : input.newerSameCellSameCard ? 'yes' : 'no', evidence: `${input.newerSameCellSameCard === undefined ? '같은 칸·카드 새 draft 관계 미관측' : `same-cell-same-card-newer=${input.newerSameCellSameCard}`}; 관측 표지이며 대체 증거가 아님` },
    'idle-48h': { state: Number.isFinite(ageHours) ? (idle48h ? 'yes' : 'no') : 'unknown', evidence: Number.isFinite(ageHours) ? `head age=${ageHours.toFixed(1)}h` : 'head commit 시각 미관측' },
    protected: { state: protectedState ? 'yes' : 'no', evidence: protectedLabel ? `보호 표지=${protectedLabel}`
      : intentHold ? draftIntentHoldReason(intentHold) : '보호 표지 없음' },
    'recent-commit': { state: Number.isFinite(latestCommit) ? (recentCommit ? 'yes' : 'no') : 'unknown', evidence: Number.isFinite(latestCommit) ? `last commit=${draft.latestCommitAt}; cutoff=09:30 KST` : 'head commit 시각 미관측' },
    running: { state: running ? 'yes' : runNotRunning ? 'no' : 'unknown', evidence: running ? `run=${input.runStatus ?? 'elanous:running'}` : runNotRunning ? `종결 run=${input.runStatus}` : `run 상태 미관측${input.runStatus ? ` (${input.runStatus})` : ''}` },
    'owner-confirmed': { state: input.ownerConfirmed === undefined ? 'unknown' : input.ownerConfirmed ? 'yes' : 'no', evidence: input.ownerConfirmed === undefined ? '소유자 출처 미관측' : input.ownerConfirmed ? '고유 카드 또는 활성 claim owner 확인' : '고유 소유자 없음' },
  } satisfies DraftTriageAssessment['checks'];
  const missingEvidence = Object.entries(checks).filter(([, check]) => check.state === 'unknown').map(([name]) => name);
  const evidence = [...Object.values(checks).map((check) => check.evidence),
    ...(input.lastFailureTail ? [`last failure: ${input.lastFailureTail}`] : [])];
  return { origin, cellId, cardId, gate: input.gate ?? 'unknown', review: input.review ?? 'unknown',
    cellStatus: input.cellStatus ?? 'unknown', nextAction, lastFailureTail: input.lastFailureTail ?? null,
    missingEvidence, checks, evidence };
}

export interface DraftTriageInput {
  draft: DraftTriagePr;
  now?: Date;
  runStatus: string | undefined;
  mergedTwins: readonly DraftTriagePr[];
  openDrafts?: readonly DraftTriagePr[];
  ageHours: number;
  liveBranches: ReadonlySet<string>;
  /** false only when the current run's final result has actually been checked and ruled out. */
  finalRunResult?: boolean;
}

export type DraftDecision = { action: 'close' | 'keep'; reason: string };

// Labels the sweeper must never close: an approval-waiting state and the human «keep» / release holds (R-PRK3).
// RELGUARD's release-path hold waits for OP approval — a long wait is not «stale» (TC review #23217).
export const PROTECTED_LABELS: ReadonlySet<string> = new Set<string>([...PR_LABELS
  .filter((label) => label.name !== 'elanous:fleet' && (label.sweep.action === 'exclude' || (label.sweep.action === 'none' && (label.axis === 'state' || label.axis === 'addon'))))
  .map((label) => label.name), RELEASE_PATH_LABEL]);

const goalId = (branch: string): string | undefined => /(?:^|[-/])goalid-([a-f0-9]+)(?=-|\/|$)/i.exec(branch)?.[1]?.toLowerCase();
export const branchStem = (branch: string): string | undefined => /^self-impl\/(.+)-[a-f0-9]{8}-r[a-f0-9]+$/i.exec(branch)?.[1];
const slot = (body?: string): string | undefined => /^칸:\s*(.+?)\s*$/m.exec(body ?? '')?.[1];
const goalText = (body?: string): string | undefined => /^골:\s*(\S.*?)\s*$/m.exec(body ?? '')?.[1];
// Auto titles name only files («src/harness: harness-queue.ts») — different goals share them, so they never identify a goal.
export const isAutoTitle = (title: string): boolean =>
  /^[\w./-]+:\s*[^\s,]+\.[a-z0-9]+(?:\s*,\s*[^\s,]+\.[a-z0-9]+)*$/i.test(title.trim());

/** Same goal (TC 10-05): ① both carry a goal identifier → compare it ② otherwise exact title ⊕ both harness drafts ⊕ same branch stem, never an auto title ③ else false. */
/** Same goal only when a verified goal identifier matches on both sides (branch goal id, else the body's «골:» line).
 *  Unlike sameGoalPr it never falls back to titles or branch stems — used where a match closes a PR. */
export function sameVerifiedGoal(a: DraftTriagePr, b: DraftTriagePr): boolean {
  const idA = goalId(a.branch), idB = goalId(b.branch);
  if (idA && idB) return idA === idB;
  // Review r7: a branch goal id on only one side cannot be checked against the other — never close on body text then.
  if (idA || idB) return false;
  const textA = goalText(a.body), textB = goalText(b.body);
  return Boolean(textA && textB && textA === textB);
}
export function sameGoalPr(a: DraftTriagePr, b: DraftTriagePr): boolean {
  const idA = goalId(a.branch), idB = goalId(b.branch);
  if (idA && idB) return idA === idB;
  const textA = goalText(a.body), textB = goalText(b.body);
  if (textA && textB) return textA === textB;
  if (!a.title || a.title !== b.title || isAutoTitle(a.title)) return false;
  const stemA = branchStem(a.branch);
  return Boolean(stemA && a.branch.startsWith('self-impl/') && b.branch.startsWith('self-impl/') && stemA === branchStem(b.branch));
}
const referencesDraft = (text: string, number: number): boolean =>
  new RegExp(`(?:\\(수확\\s*#${number}\\s*\\)|\\bsuperseded\\s*#${number}(?!\\d))`, 'i').test(text);
const landingCommentReferencesDraft = (text: string, number: number): boolean =>
  new RegExp(`\\blanding-verified\\s*:\\s*(?:draft|superseded|수확)\\s*#${number}(?!\\d)\\b`, 'i').test(text);

/**
 * Merged PRs that can cover a draft's files (all-files-landed): merged after the draft was created, on the same
 * goal lineage, slot or branch stem. Empty ⇒ all-files-landed cannot fire, so the draft's per-file history is not needed.
 */
export function laterMergedTwins(draft: DraftTriagePr, mergedTwins: readonly DraftTriagePr[]): DraftTriagePr[] {
  const lineage = goalId(draft.branch);
  const draftSlot = slot(draft.body);
  const stem = branchStem(draft.branch);
  const created = Date.parse(draft.createdAt ?? '');
  const compatible = (pr: DraftTriagePr): boolean =>
    !(lineage && goalId(pr.branch) && goalId(pr.branch) !== lineage)
    && !(draftSlot && slot(pr.body) && slot(pr.body) !== draftSlot);
  return mergedTwins.filter((pr) => pr.number !== draft.number && Number.isFinite(created)
    && Number.isFinite(Date.parse(pr.mergedAt ?? '')) && Date.parse(pr.mergedAt!) > created
    && compatible(pr) && ((lineage && goalId(pr.branch) === lineage)
      || (draftSlot && slot(pr.body) === draftSlot) || (stem && branchStem(pr.branch) === stem)));
}

/**
 * DRAFT-ZERO — explicit harvest-deferred marker: the exact PR-metadata key·value a failed run's termination
 * path records when the draft's changes must survive the sweep for harvest. The marker line is
 * `수확보류: harvest-deferred` (body key·value, never a label-registry entry); the value byte-matches the keep reason.
 */
export const HARVEST_DEFERRED_MARKER_KEY = '수확보류';
export const HARVEST_DEFERRED_MARKER_VALUE = 'harvest-deferred';

const HARVEST_DEFERRED_ROW_RE = new RegExp(`^${HARVEST_DEFERRED_MARKER_KEY}:\\s*([^\\r\\n]*)$`);
const HARVEST_DEFERRED_CONFLICT_RE = new RegExp(`^\\s*${HARVEST_DEFERRED_MARKER_KEY}\\s*:`);

/** Verified only when at least one unindented `수확보류:` body line exists and every such line carries exactly the marker value — missing, indented or conflicting lines never verify. */
export function harvestDeferredMarker(body: string | undefined): boolean {
  const lines = (body ?? '').split(/\r?\n/);
  const rows = lines.flatMap((line) => {
    const match = HARVEST_DEFERRED_ROW_RE.exec(line);
    return match ? [match[1]!.trim()] : [];
  });
  return lines.filter((line) => HARVEST_DEFERRED_CONFLICT_RE.test(line)).length === rows.length
    && rows.length > 0 && rows.every((value) => value === HARVEST_DEFERRED_MARKER_VALUE);
}

export function decideDraft({ draft, runStatus, mergedTwins, openDrafts, ageHours, liveBranches, finalRunResult, now = new Date() }: DraftTriageInput): DraftDecision {
  // DRAFT-ZERO — a verified harvest-deferred marker is the strongest hold: it outranks protected labels
  // and every close rule, so a failed run's harvestable draft survives the sweep for harvest.
  if (runStatus === 'failed' && harvestDeferredMarker(draft.body)) return { action: 'keep', reason: 'harvest-deferred' };
  const intentHold = parseDraftIntentHold(draft.body, now);
  if (intentHold) return { action: 'keep', reason: draftIntentHoldReason(intentHold) };
  const held = draft.labels?.find((label) => PROTECTED_LABELS.has(label));
  if (held) return { action: 'keep', reason: `label:${held}` };
  if (runStatus !== 'self-implement.result final' && draft.branch && liveBranches.has(draft.branch)
    && finalRunResult === undefined && runStatus !== 'running' && runStatus !== 'probable-running') {
    return { action: 'keep', reason: 'branch-finality-unobserved' };
  }
  if (runStatus === 'running' || runStatus === 'probable-running' ||
    (runStatus !== 'self-implement.result final' && draft.branch && liveBranches.has(draft.branch))) {
    return { action: 'keep', reason: 'live' };
  }
  const lineage = goalId(draft.branch);
  const draftSlot = slot(draft.body);
  const stem = branchStem(draft.branch);
  const compatible = (pr: DraftTriagePr): boolean =>
    !(lineage && goalId(pr.branch) && goalId(pr.branch) !== lineage)
    && !(draftSlot && slot(pr.body) && slot(pr.body) !== draftSlot);
  const twin = mergedTwins.find((pr) => pr.number !== draft.number && compatible(pr) && sameGoalPr(draft, pr));
  if (twin) return { action: 'close', reason: `superseded-by #${twin.number}` };
  const createdAt = Date.parse(draft.createdAt ?? '');
  const newer = stem && draft.title && Number.isFinite(createdAt) ? openDrafts
    ?.filter((pr) => pr.number !== draft.number && pr.title === draft.title && branchStem(pr.branch) === stem && sameGoalPr(draft, pr)
      && Number.isFinite(Date.parse(pr.createdAt ?? '')) && Date.parse(pr.createdAt!) > createdAt)
    .sort((a, b) => Date.parse(b.createdAt!) - Date.parse(a.createdAt!) || b.number - a.number)[0] : undefined;
  if (newer) return { action: 'close', reason: `duplicate-of-open #${newer.number}` };
  const harvest = mergedTwins.find((pr) => pr.number !== draft.number && compatible(pr) && (
    [pr.mergeCommitMessage, pr.body].some((text) => text && referencesDraft(text, draft.number))
    || pr.landingVerifiedComments?.some((text) => landingCommentReferencesDraft(text, draft.number))
  ));
  if (harvest) return { action: 'close', reason: `superseded-by #${harvest.number} (harvest #${draft.number})` };
  const created = Date.parse(draft.createdAt ?? '');
  const files = draft.changedFiles;
  const later = laterMergedTwins(draft, mergedTwins);
  if (files?.length && files.every((file) => {
    const changed = Date.parse(draft.latestFileChanges?.[file] ?? '');
    return Number.isFinite(changed) && changed >= created && later.some((pr) =>
      pr.changedFiles?.includes(file) && Date.parse(pr.mergedAt!) > changed);
  })) {
    const covering = later.filter((pr) => pr.changedFiles?.some((file) => files.includes(file)
      && Date.parse(pr.mergedAt!) > Date.parse(draft.latestFileChanges![file]!)));
    return { action: 'close', reason: `superseded-by #${covering.map((pr) => pr.number).join(', #')} (all-files-landed)` };
  }
  if (!runStatus) return draftStalled(ageHours)
    ? { action: 'close', reason: 'stale-unobserved' }
    : { action: 'keep', reason: 'unobserved' };
  if (runStatus === 'self-implement.result final') return draftStalled(ageHours)
    ? { action: 'close', reason: 'stale-ended-run (self-implement.result final; worktree is not live)' }
    : { action: 'keep', reason: 'recent (self-implement.result final; worktree is not live)' };
  if (draftStalled(ageHours)) return { action: 'close', reason: 'stale-ended-run' };
  return { action: 'keep', reason: 'recent' };
}
