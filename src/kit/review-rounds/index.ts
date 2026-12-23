// kit/review-rounds — REVIEW-ROUNDS-6COURSE (0.4.20 P0 · owner OP · CEO 12-13 «1라운드 6꼴 트리아지» · 12-19 «문서 + 로직화»).
// The one reader of graphs/policies/review-rounds.yaml · design = 내부 문서 `REVIEW-ROUNDS`.
//
// S: the r1 evaluation (kit/review-loop/r1-eval.ts) fixes the r1 cores once and later rounds only check them; nothing picked what the
//    PR does next, and nothing asked for a direction when the rounds went on (12-14: five PRs at r6–r8 with no decision).
// A: decideCourse() — on the PR's first FAIL, the first course of `order` whose fact rule holds (close · prerequisite · smart-merge ·
//    re-pregate · core-edge-split · fleet-repair) · recorded once per PR (ledger `review-triage-course`). planRound() — every round of
//    the hand door (`eln self review`): the round number, the PR's course, its recorded direction, and `directionRequired` when the
//    round is at/past `direction_by` with no direction row · the r1 core closure (open / closed of the r1 gate).
// 세 얼굴: 관측 = review row `reviewRounds` ⊕ ledger rows ⊕ the printed block / 판단 근거 = review-rounds.yaml ⊕ r1 evaluation ⊕ facts /
//          수복과 인계 = the course's prescription row · direction-required → one mail to the writer seat · prerequisite → BRD
//          proposal row ⊕ hold label (kit/review-rounds/live.ts).
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

export const REVIEW_ROUNDS_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/review-rounds.yaml');

export const COURSES = ['re-pregate', 'smart-merge', 'fleet-repair', 'core-edge-split', 'close', 'prerequisite'] as const;
export type Course = typeof COURSES[number];
export const COURSE_ROW = 'review-triage-course';
export const DIRECTION_ROW = 'review-direction';
export const DIRECTION_REQUIRED_ROW = 'review-direction-required';
export const PREREQUISITE_ROW = 'review-prerequisite-proposal';

/** Proof switch (scenes only): `off` = the door behaves as before this cell (no course · no direction) — every scene must go RED. */
export const reviewRoundsMutation = { off: false };

export interface Prescription { readonly actor: string; readonly door: string; readonly dueMin: number; readonly verify: string }
export interface ReviewRoundsPolicy {
  readonly enabled: boolean;
  readonly pregateHold: { readonly always: readonly string[]; readonly withOpenMust: readonly string[] };
  readonly order: readonly Course[];
  readonly greenStatuses: readonly string[];
  readonly conflictMergeable: readonly string[];
  readonly behindMergeStates: readonly string[];
  /** Heads whose merge fact the direction tick may read again in one run. */
  readonly mergeReadsPerTick: number;
  /** Repairs one direction tick may request. */
  readonly repairsPerTick: number;
  readonly closedStates: readonly string[];
  readonly envMarkers: readonly RegExp[];
  readonly mostlyClosed: number;
  readonly stallAfter: number;
  readonly directionBy: number;
  readonly directionChoices: readonly string[];
  readonly notify: { readonly directionTo: string; readonly stalledTo: string; readonly candidateTo: string; readonly fallbackTo: string; readonly repairTo?: string; readonly from: string };
  readonly prerequisite: { readonly holdLabel: string; readonly proposalActor: string };
  readonly prescriptions: Readonly<Record<Course, Prescription>>;
  readonly ledger: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (m: string): never => { throw new Error(`review-rounds policy: ${m}`); };
const strList = (v: unknown, w: string): string[] => (Array.isArray(v) && v.every(x => typeof x === 'string' && x.trim()) ? v as string[] : fail(`${w} must be a list of strings`));
const str = (o: Record<string, unknown>, k: string, w: string): string => (typeof o[k] === 'string' && (o[k] as string).trim() ? (o[k] as string).trim() : fail(`${w}${k} must be a non-empty string`));
const isCourse = (s: string): s is Course => (COURSES as readonly string[]).includes(s);

export function parseReviewRoundsPolicy(text: string): ReviewRoundsPolicy {
  const p = parse(text) as unknown;
  if (!isObj(p)) return fail('not a mapping');
  if (p.version !== 1) fail('version must be 1');
  if (typeof p.enabled !== 'boolean') fail('enabled must be true/false');
  const hold = isObj(p.pregate_hold) ? p.pregate_hold : fail('pregate_hold must be a mapping');
  const verdicts = (key: string) => {
    const values = strList(hold[key], 'pregate_hold.' + key).map(v => v.trim().toUpperCase());
    if (!values.length || values.some(v => !/^[A-Z]+$/u.test(v))) fail('invalid pregate hold verdicts');
    return [...new Set(values)];
  };
  const pregateHold = { always: verdicts('always'), withOpenMust: verdicts('with_open_must') };
  const courses = strList(p.courses, 'courses');
  if (courses.length !== COURSES.length || !COURSES.every(c => courses.includes(c))) fail(`courses must be exactly ${COURSES.join(' · ')}`);
  const order = strList(p.order, 'order');
  if (order.length !== COURSES.length || !order.every(isCourse) || new Set(order).size !== order.length) fail('order must list every course once');
  const facts = isObj(p.facts) ? p.facts : fail('facts must be a mapping');
  const envMarkers = strList(facts.env_markers, 'facts.env_markers').map(s => new RegExp(s, 'i'));
  const rounds = isObj(p.rounds) ? p.rounds : fail('rounds must be a mapping');
  const directionBy = typeof rounds.direction_by === 'number' && Number.isInteger(rounds.direction_by) && rounds.direction_by >= 2 ? rounds.direction_by : fail('rounds.direction_by must be an integer ≥ 2');
  const directionChoices = strList(p.direction_choices, 'direction_choices');
  if (!directionChoices.includes('continue') || !COURSES.every(c => directionChoices.includes(c))) fail('direction_choices must hold continue and every course');
  const notify = isObj(p.notify) ? p.notify : fail('notify must be a mapping');
  const pre = isObj(p.prerequisite) ? p.prerequisite : fail('prerequisite must be a mapping');
  const rx = isObj(p.prescriptions) ? p.prescriptions : fail('prescriptions must be a mapping');
  const prescriptions = Object.fromEntries(COURSES.map((c) => {
    const r = isObj(rx[c]) ? rx[c] as Record<string, unknown> : fail(`prescriptions.${c} missing`);
    const dueMin = typeof r.due_min === 'number' && r.due_min > 0 ? r.due_min : fail(`prescriptions.${c}.due_min must be > 0`);
    return [c, { actor: str(r, 'actor', `prescriptions.${c}.`), door: str(r, 'door', `prescriptions.${c}.`), dueMin, verify: str(r, 'verify', `prescriptions.${c}.`) }];
  })) as Record<Course, Prescription>;
  return {
    enabled: p.enabled as boolean, pregateHold, order: order as Course[],
    greenStatuses: strList(facts.green_statuses, 'facts.green_statuses'),
    conflictMergeable: strList(facts.conflict_mergeable, 'facts.conflict_mergeable'),
    behindMergeStates: strList(facts.behind_merge_states, 'facts.behind_merge_states'),
    mergeReadsPerTick: Number.isSafeInteger(facts.merge_reads_per_tick) ? Math.min(50, Math.max(1, Number(facts.merge_reads_per_tick))) : fail('facts.merge_reads_per_tick must be an integer'),
    closedStates: strList(facts.closed_states, 'facts.closed_states'),
    envMarkers, directionBy, directionChoices,
    mostlyClosed: typeof rounds.mostly_closed === 'number' ? Math.min(1, Math.max(0, rounds.mostly_closed)) : fail('mostly_closed'),
    repairsPerTick: Number.isSafeInteger(rounds.repairs_per_tick) ? Math.max(1, Number(rounds.repairs_per_tick)) : fail('rounds.repairs_per_tick must be an integer'),
    stallAfter: Number.isSafeInteger(rounds.stall_after) ? Math.max(1, Number(rounds.stall_after)) : fail('stall_after'),
    notify: { directionTo: str(notify, 'direction_to', 'notify.'), stalledTo: str(notify, 'stalled_to', 'notify.'),
      candidateTo: str(notify, 'candidate_to', 'notify.'), fallbackTo: str(notify, 'fallback_to', 'notify.'), from: str(notify, 'from', 'notify.'),
      ...(notify.repair_to ? { repairTo: str(notify, 'repair_to', 'notify.') } : {}) },
    prerequisite: { holdLabel: str(pre, 'hold_label', 'prerequisite.'), proposalActor: str(pre, 'proposal_actor', 'prerequisite.') },
    prescriptions, ledger: str(p, 'ledger', ''),
  };
}

export function loadReviewRoundsPolicy(path = process.env.ELANOUS_REVIEW_ROUNDS_POLICY || REVIEW_ROUNDS_POLICY_FILE): ReviewRoundsPolicy {
  return parseReviewRoundsPolicy(readFileSync(path, 'utf8'));
}
export function tryLoadReviewRoundsPolicy(path?: string): ReviewRoundsPolicy | null {
  try { return loadReviewRoundsPolicy(path); } catch { return null; }
}

// ── the course of an r1 FAIL ─────────────────────────────────────────────────────────────────────────────────────

export interface CellFact { readonly id: string; readonly status: string | null; readonly predecessors: ReadonlyArray<{ readonly id: string; readonly status: string | null }> }
export interface MergeFact { readonly mergeable?: string; readonly mergeStateStatus?: string; readonly state?: string }
export interface CourseFacts {
  /** The r1 cores (kit/review-loop/r1-eval.ts R1Eval.core texts). */
  readonly core: readonly string[];
  readonly splitSuggested: boolean;
  /** gh pr view mergeable / mergeStateStatus / state · null = unread (no merge rule holds). */
  readonly merge: MergeFact | null;
  /** Cells the PR names (kit/cell-busy prCellIds) with board status and predecessor status · status null = not on the board read ·
   *  null = the board could not be read (unread). */
  readonly cells: readonly CellFact[] | null;
}
export interface CourseDecision {
  readonly course: Course;
  readonly why: string;
  readonly prescription: Prescription;
  /** prerequisite: the predecessor cells not yet green. */
  readonly unmet?: readonly string[];
  /** A fact the rules read was unread (merge state · a cell or predecessor status) — the course is shown but not fixed: the next
   *  round decides again (#48254 r1: an unread conflict / predecessor must never fix fleet-repair for good). */
  readonly provisional?: true;
}

const short = (s: string, n = 140) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/** The first course of the policy order whose rule holds (pure). Every course has a rule; `fleet-repair` is the core-left case and
 *  `core-edge-split` the no-core case, so one always holds. */
export function decideCourse(f: CourseFacts, p: ReviewRoundsPolicy): CourseDecision {
  const green = (s: string | null) => s !== null && p.greenStatuses.includes(s);
  const cells = f.cells ?? [];
  const rules: Record<Course, () => { why: string; unmet?: string[] } | null> = {
    close: () => {
      if (f.merge?.state && p.closedStates.includes(f.merge.state)) return { why: `PR ${f.merge.state.toLowerCase()}` };
      if (cells.length && cells.every(c => green(c.status))) return { why: `cell(s) already ${cells.map(c => `${c.id}=${c.status}`).join(', ')}` };
      return null;
    },
    prerequisite: () => {
      const unmet = [...new Set(cells.flatMap(c => c.predecessors.filter(x => x.status !== null && !green(x.status)).map(x => x.id)))];
      return unmet.length ? { why: `predecessor not green: ${unmet.join(', ')}`, unmet } : null;
    },
    'smart-merge': () => {
      if (f.merge?.mergeable && p.conflictMergeable.includes(f.merge.mergeable)) return { why: `mergeable ${f.merge.mergeable}` };
      if (f.merge?.mergeStateStatus && p.behindMergeStates.includes(f.merge.mergeStateStatus)) return { why: `merge state ${f.merge.mergeStateStatus}` };
      return null;
    },
    're-pregate': () => (f.core.length && f.core.every(c => p.envMarkers.some(r => r.test(c))) ? { why: `every r1 core is an environment finding (${f.core.length})` } : null),
    'core-edge-split': () => (!f.core.length ? { why: 'no r1 core — edges only (scene / reject / cell)' }
      : f.splitSuggested ? { why: `r1 core work above the split size (${f.core.length} cores)` } : null),
    'fleet-repair': () => (f.core.length ? { why: `r1 core defect(s) ${f.core.length}: ${short(f.core[0]!, 80)}` } : null),
  };
  const unread = f.merge === null || f.cells === null;
  for (const c of p.order) {
    const hit = rules[c]();
    // close · prerequisite read facts that are already known when they hold; any other course is provisional while a fact is unread.
    if (hit) return { course: c, why: hit.why, prescription: p.prescriptions[c], ...(hit.unmet ? { unmet: hit.unmet } : {}),
      ...(unread && c !== 'close' && c !== 'prerequisite' ? { provisional: true as const } : {}) };
  }
  // Unreachable by construction (fleet-repair ⊕ core-edge-split cover every core count); kept fail-safe.
  return { course: 'fleet-repair', why: 'no rule held', prescription: p.prescriptions['fleet-repair'] };
}

// ── ledger ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface DirectionFacts {
  round: number; counts: number[]; delta: number; repeated: number; added: number; closedShare: number;
  conflicting: boolean; security4: boolean; edges: number; candidate: boolean; recell: boolean;
}
export type RoundsLedgerRow =
  | { at: string; kind: 'review-act'; pr: number; head: string; door: string; state: 'queued' | 'sent'; to: string; line: string; job?: string }
  | { at: string; kind: typeof COURSE_ROW; pr: number; head: string; course: Course; why: string; actor: string; door: string; dueMin: number; verify: string; unmet?: string[] }
  | { at: string; kind: typeof DIRECTION_ROW; pr: number; choice: string; reason: string; by: string; head?: string; facts?: DirectionFacts }
  | { at: string; kind: typeof DIRECTION_REQUIRED_ROW; pr: number; head: string; round: number; owner: string; notified: boolean }
  | { at: string; kind: typeof PREREQUISITE_ROW; pr: number; head: string; unmet: string[]; actor: string; door: string; holdLabel: string; labeled: boolean | null };

export function appendRoundsLedger(root: string, p: ReviewRoundsPolicy, row: RoundsLedgerRow): void {
  const path = join(root, p.ledger);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(row)}\n`);
}

export function readRoundsLedger(root: string, p: ReviewRoundsPolicy): RoundsLedgerRow[] {
  let text: string;
  try { text = readFileSync(join(root, p.ledger), 'utf8'); } catch { return []; }
  const out: RoundsLedgerRow[] = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { out.push(JSON.parse(line) as RoundsLedgerRow); } catch { /* torn */ } }
  return out;
}

const ofPr = <K extends RoundsLedgerRow['kind']>(rows: readonly RoundsLedgerRow[], pr: number, kind: K) =>
  rows.filter((r): r is Extract<RoundsLedgerRow, { kind: K }> => r.kind === kind && Number(r.pr) === pr);
/** The PR's course — the FIRST course row (PR fixed · never recomputed). */
export const courseRowOf = (rows: readonly RoundsLedgerRow[], pr: number) => ofPr(rows, pr, COURSE_ROW)[0] ?? null;
/** The PR's latest recorded direction. */
export const directionRowOf = (rows: readonly RoundsLedgerRow[], pr: number) => ofPr(rows, pr, DIRECTION_ROW).at(-1) ?? null;
/** A delivered direction-required notice of this head (a failed mail is retried on the next observation). */
export const directionRequiredRowOf = (rows: readonly RoundsLedgerRow[], pr: number, head: string) =>
  ofPr(rows, pr, DIRECTION_REQUIRED_ROW).find(r => r.head === head && r.notified) ?? null;
/** A prerequisite proposal whose hold label landed (labeled null = no gh port · a failed label is retried). */
export const prerequisiteRowOf = (rows: readonly RoundsLedgerRow[], pr: number) => ofPr(rows, pr, PREREQUISITE_ROW).find(r => r.labeled !== false) ?? null;

/** A direction choice for `eln self review-direction` → the row, or the refusal text. */
export function directionRow(i: { pr: number; choice: string; reason: string; by: string; head?: string; at: string }, p: ReviewRoundsPolicy): RoundsLedgerRow | string {
  if (!Number.isInteger(i.pr) || i.pr <= 0) return 'pr must be a positive integer';
  if (!p.directionChoices.includes(i.choice)) return `choice must be one of ${p.directionChoices.join(' · ')}`;
  if (!i.reason.trim()) return '--reason is required (the direction needs its ground)';
  if (!i.by.trim()) return '--by is required';
  return { at: i.at, kind: DIRECTION_ROW, pr: i.pr, choice: i.choice, reason: short(i.reason, 400), by: i.by.trim(), ...(i.head ? { head: i.head } : {}) };
}

// ── the round plan of the hand door ──────────────────────────────────────────────────────────────────────────────

export interface ReviewRoundsField {
  readonly v: 1;
  readonly round: number;
  readonly merge?: MergeFact | null;
  readonly roundCap: number;
  readonly directionBy: number;
  readonly course: (CourseDecision & { readonly fresh: boolean; readonly decidedHead: string }) | null;
  readonly direction: { readonly choice: string; readonly by: string; readonly at: string; readonly reason: string } | null;
  readonly directionRequired: boolean;
  /** r1 core closure: r1 = every core open · later rounds = the r1 gate's open / closed. */
  readonly r1Core: { readonly total: number; readonly open: number; readonly closed: number; readonly allClosed: boolean };
  /** The writer seat the direction-required mail goes to. */
  readonly owner: string;
  /** prerequisite course: the PR is held (hold label) until the predecessor is green. */
  readonly hold?: { readonly label: string; readonly unmet: readonly string[] };
}

export interface PlanInput {
  readonly pr: number;
  readonly head: string;
  readonly mode: 'r1' | 'r1-repeat' | 'gate';
  /** The round number of this head (roundNumber). */
  readonly round: number;
  readonly roundCap: number;
  readonly r1Core: { readonly total: number; readonly open: number };
  readonly ledger: readonly RoundsLedgerRow[];
  readonly owner: string;
  /** Read only when the PR has no course yet and this is its r1 FAIL. */
  readonly facts: () => CourseFacts;
}

/** One round's plan (pure over the ledger rows ⊕ the facts port) · null = the switch is off. */
export function planRound(i: PlanInput, p: ReviewRoundsPolicy): ReviewRoundsField | null {
  if (reviewRoundsMutation.off || !p.enabled) return null;
  const saved = courseRowOf(i.ledger, i.pr);
  let course: ReviewRoundsField['course'] = null;
  if (saved) course = { course: saved.course, why: saved.why, prescription: { actor: saved.actor, door: saved.door, dueMin: saved.dueMin, verify: saved.verify },
    ...(saved.unmet ? { unmet: saved.unmet } : {}), fresh: false, decidedHead: saved.head };
  // No recorded course yet: decide now (the r1 FAIL · or a later round when the r1 decision was provisional or its row was lost).
  else if (i.mode === 'r1' || i.r1Core.total > 0 || i.round > 1) course = { ...decideCourse(i.facts(), p), fresh: true, decidedHead: i.head };
  const d = directionRowOf(i.ledger, i.pr);
  const direction = d ? { choice: d.choice, by: d.by, at: d.at, reason: d.reason } : null;
  const directionRequired = i.round >= p.directionBy && !direction;
  const closed = Math.max(0, i.r1Core.total - i.r1Core.open);
  return {
    v: 1, round: i.round, roundCap: i.roundCap, directionBy: p.directionBy, course, direction, directionRequired,
    r1Core: { total: i.r1Core.total, open: i.r1Core.open, closed, allClosed: i.r1Core.open === 0 }, owner: i.owner,
    ...(course?.course === 'prerequisite' ? { hold: { label: p.prerequisite.holdLabel, unmet: course.unmet ?? [] } } : {}),
  };
}

/** The round number of `head`: distinct reviewed heads of the PR from its r1 head on (oldest first) · a head not yet saved = the next ·
 *  the unsaved r1 head = round 1. */
export function roundNumber(rows: ReadonlyArray<{ readonly head: string; readonly at: string }>, head: string, r1Head: string | null): number {
  const h = head.toLowerCase();
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  // The r1 head not saved yet (its own r1 round) → count nothing before it: rows older than the r1 FAIL are no review rounds.
  const r1At = r1Head ? sorted.findIndex(r => r.head === r1Head.toLowerCase()) : 0;
  const from = r1At < 0 ? sorted.length : r1At;
  const heads: string[] = [];
  for (const r of sorted.slice(from)) if (!heads.includes(r.head)) heads.push(r.head);
  const at = heads.indexOf(h);
  return at >= 0 ? at + 1 : heads.length + 1;
}

const COURSE_KO: Record<Course, string> = {
  're-pregate': '① 재pregate', 'smart-merge': '② 스마트 머지', 'fleet-repair': '③ 함대 수리', 'core-edge-split': '④ 코어/엣지 분할', close: '⑤ 닫기', prerequisite: '⑥ 선행 칸',
};
export const courseLabel = (c: string): string => (isCourse(c) ? COURSE_KO[c] : c);

/** What the hand reads (text mode). */
export function renderRoundPlan(f: ReviewRoundsField): string {
  const lines = [`━━ 리뷰 라운드 r${f.round}/${f.roundCap} — 방향 결정 기한 r${f.directionBy} · r1 코어 닫힘 ${f.r1Core.closed}/${f.r1Core.total}${f.r1Core.allClosed ? ' (전부 닫힘)' : ''} ━━`];
  if (f.course) lines.push(`6꼴 트리아지 (${f.course.provisional ? '잠정 · 읽지 못한 사실이 있어 다음 라운드에 다시 정한다' : `PR 고정${f.course.fresh ? ' · 이번 라운드에서 결정' : ` · ${f.course.decidedHead.slice(0, 12)} 에서 결정`}`}): ${courseLabel(f.course.course)} — ${f.course.why}`,
    `  처방: ${f.course.prescription.actor} · ${f.course.prescription.door} · ${f.course.prescription.dueMin}분 · 확인 ${f.course.prescription.verify}`);
  if (f.hold) lines.push(`  ⛔ PR 보류(${f.hold.label}) — 선행 칸 ${f.hold.unmet.join(', ')} 초록 전엔 구현 불가 · 선행 칸 등록 제안 → BRD`);
  if (f.direction) lines.push(`방향: ${f.direction.choice === 'continue' ? '계속' : courseLabel(f.direction.choice)} (${f.direction.by} · ${f.direction.reason})`);
  if (f.directionRequired) lines.push(`⚠ direction-required — r${f.round} 인데 방향(계속 / 6꼴 중 전환) 기록 없음 · 방향 없는 r${f.directionBy} 초과 핑퐁 = 결함`,
    `  기록: eln self review-direction ${'<pr>'} <continue|${COURSES.join('|')}> --reason '<근거>' --by <자리>`);
  return lines.join('\n');
}
