// kit/obligation-ledger — ADMIN-STEWARD-LOOP (대표 11-30 10:5x «ADMIN 은 2번 — 루프 에이전트로»).
//
// S: company administration (filings · registrations · renewals · tax) sat with an eln tab that mostly did OP's paperwork; the
//    obligations ledger it kept had every item `due: unknown` and nothing read it on a clock — a confirmed deadline would have
//    reached a person only if the tab happened to look.
// C: the work is a ledger read on a calendar: an item with a confirmed date needs its preparation (evidence paths ⊕ the human
//    steps in order) at D-30 · D-7 · D-1; an item without one needs a question, batched weekly. A person logs in, signs, pays and
//    submits — the agent never does, and never edits the ledger or a source document.
// A: this kit is pure judgment — parse the ledger and the pack · today in the instance's day offset · days left per item · the
//    rung due now (once per item × due × rung) · the overdue card · the weekly question batch · KPI (deadline_missed ·
//    d7_ready_pct) · the card texts. Every number is the agent.yaml `policies:`; the vocabulary (card kind · done / waiting
//    statuses · where the ledger is) is graphs/policies/<pack>.yaml. The ledger LOCATION is never in the repo: the pack names
//    an instance setting key, read from the agent home (instance side).
//
// 세 얼굴: 관측 = the ledger (read only) ⊕ <home>/obligations.json (carded keys · last question batch · KPI) / 판단 근거 =
//   daysLeft vs the rungs · status vocabulary of the pack / 수복과 인계 = one card per rung to the L0 seat (a `consult` mail → the
//   COS door's ② important lane) · the person does the step and records it in the ledger · the next tick reads it.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

const DAY_MS = 86_400_000; // not-policy: unit conversion
const MIN_MS = 60_000; // not-policy: unit conversion
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const KEY_RE = /^[a-z][a-z0-9_]{0,62}$/u;
const FILE_RE = /^[a-z][a-z0-9_.-]{0,62}$/u;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

// ── pack (graphs/policies/<pack>.yaml) ─────────────────────────────────────────────────────────────────────────────────
export interface ObligationPack {
  /** Where the ledger is: an instance setting (`<agent home>/<instanceFile>` → `<instanceKey>: <path>`), never a repo path. */
  readonly ledger: { readonly instanceFile: string; readonly instanceKey: string; readonly link: string };
  /** The mail kind of every card (a router decision kind that the public mirror never copies). */
  readonly cardKind: string;
  /** Statuses that close an item (no card · not counted). */
  readonly doneStatuses: ReadonlySet<string>;
  /** Statuses that mean «a person has it» (count as ready for D-7). */
  readonly humanStatuses: ReadonlySet<string>;
  /** Kinds the public mirror copies — the pack refuses a card kind in this list (외부 전달 0). */
  readonly neverKinds: ReadonlySet<string>;
}

export function parseObligationPack(text: string): { pack: ObligationPack | null; errors: string[] } {
  const errors: string[] = [];
  let raw: unknown;
  try { raw = parseYaml(text); } catch (e) { return { pack: null, errors: [`pack is not YAML: ${e instanceof Error ? e.message : String(e)}`] }; }
  const o = isObj(raw) ? raw : {};
  if (o.version !== 1) errors.push('version must be 1');
  const l = isObj(o.ledger) ? o.ledger : {};
  const instanceFile = str(l.instance_file); const instanceKey = str(l.instance_key); const link = str(l.link);
  if (!FILE_RE.test(instanceFile)) errors.push('ledger.instance_file must be a file name inside the agent home');
  if (!KEY_RE.test(instanceKey)) errors.push('ledger.instance_key must be a snake_case key');
  if (!FILE_RE.test(link)) errors.push('ledger.link must be a file name inside the agent home');
  // a path in the pack is refused — the location is instance-side only
  for (const k of Object.keys(l)) if (!['instance_file', 'instance_key', 'link'].includes(k)) errors.push(`ledger.${k}: unknown key (the ledger location is an instance setting, never a pack value)`);
  const c = isObj(o.card) ? o.card : {};
  const cardKind = str(c.kind).toLowerCase();
  const neverKinds = new Set(strs(c.never_kinds).map(k => k.toLowerCase()));
  if (!cardKind) errors.push('card.kind is required');
  if (!neverKinds.size) errors.push('card.never_kinds is required (the kinds the public mirror copies)');
  if (neverKinds.has(cardKind)) errors.push(`card.kind ${cardKind} is a mirrored kind — cards must stay inside`);
  const s = isObj(o.statuses) ? o.statuses : {};
  const doneStatuses = new Set(strs(s.done)); const humanStatuses = new Set(strs(s.human));
  if (!doneStatuses.size) errors.push('statuses.done is required');
  if (errors.length) return { pack: null, errors };
  return { pack: { ledger: { instanceFile, instanceKey, link }, cardKind, doneStatuses, humanStatuses, neverKinds }, errors };
}

// ── ledger ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ObligationItem {
  readonly id: string; readonly title: string; readonly basis: string;
  /** YYYY-MM-DD when confirmed · null = unknown (or not a calendar date — `problem` says which). */
  readonly due: string | null;
  readonly cycle: string; readonly owner: string; readonly status: string;
  readonly docs: readonly string[]; readonly humanSteps: readonly string[]; readonly receipt: string;
  readonly problem?: string;
}

const validDate = (s: string): boolean => {
  const m = DATE_RE.exec(s); if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};

/** The ledger → items (read only · an unparsable ledger is null). Pure. */
export function parseLedger(text: string): { items: ObligationItem[]; errors: string[] } | null {
  let raw: unknown;
  try { raw = parseYaml(text); } catch { return null; }
  if (!isObj(raw) || !Array.isArray(raw.items)) return null;
  const items: ObligationItem[] = []; const errors: string[] = []; const seen = new Set<string>();
  raw.items.forEach((it, i) => {
    if (!isObj(it)) { errors.push(`items[${i}] is not a mapping`); return; }
    const id = str(it.id);
    if (!ID_RE.test(id)) { errors.push(`items[${i}].id missing or not an id`); return; }
    if (seen.has(id)) { errors.push(`items[${i}].id ${id} repeats`); return; }
    seen.add(id);
    // YAML may read an unquoted date as a Date
    const dueRaw = it.due instanceof Date && Number.isFinite(it.due.getTime()) ? it.due.toISOString().slice(0, 10) : str(it.due);
    const due = validDate(dueRaw) ? dueRaw : null;
    const problem = due === null && dueRaw && dueRaw.toLowerCase() !== 'unknown' ? `due ${JSON.stringify(dueRaw)} is not YYYY-MM-DD — treated as unknown` : undefined;
    items.push({ id, title: str(it.title), basis: str(it.basis), due, cycle: str(it.cycle) || 'unknown', owner: str(it.owner), status: str(it.status) || 'todo',
      docs: strs(it.docs), humanSteps: strs(it.human_steps), receipt: str(it.receipt), ...(problem ? { problem } : {}) });
  });
  return { items, errors };
}

// ── policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface ObligationPolicy {
  /** preparation rungs in days before the due date, far → near (D-30 · D-7 · D-1) */
  readonly rungs: readonly number[];
  readonly midDays: number;
  readonly questionEveryDays: number;
  /** the instance's calendar day offset from UTC (minutes) */
  readonly dayOffsetMin: number;
}
export function obligationPolicy(pn: (name: string) => number): ObligationPolicy {
  const far = pn('rung_far_days'); const mid = pn('rung_mid_days'); const near = pn('rung_near_days');
  return { rungs: [far, mid, near].sort((a, b) => b - a), midDays: mid, questionEveryDays: pn('question_every_days'), dayOffsetMin: pn('day_offset_min') };
}

/** Today in the instance's calendar (YYYY-MM-DD). */
export const dayOf = (now: Date, offsetMin: number): string => new Date(now.getTime() + offsetMin * MIN_MS).toISOString().slice(0, 10);
/** Whole days from today to the due date (negative = past). */
export const daysLeft = (due: string, today: string): number => Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
/** The rung due now: the nearest rung that daysLeft has reached · null = before the first rung (or past). */
export function rungOf(left: number, rungs: readonly number[]): number | null {
  if (left < 0) return null;
  const reached = rungs.filter(r => left <= r);
  return reached.length ? Math.min(...reached) : null;
}

// ── state (<agent home>/obligations.json) ─────────────────────────────────────────────────────────────────────────────
export interface ObligationKpi { readonly deadline_missed: number; readonly d7_ready_pct: number }
export interface ObligationState {
  /** card keys already posted (prep:<id>:<due>:D-<rung> · overdue:<id>:<due> · questions:<day>) */
  carded: string[];
  lastQuestionsAt: string | null;
  kpi?: ObligationKpi;
  /** the last read: counts only (no item text — the state file stays free of the ledger's content) */
  lastRead?: { at: string; items: number; confirmed: number; unknown: number; done: number };
}
export const STATE_FILE = 'obligations.json';
export function readObligationState(home: string): ObligationState {
  try {
    const j = JSON.parse(readFileSync(join(home, STATE_FILE), 'utf8')) as Partial<ObligationState>;
    return { carded: Array.isArray(j.carded) ? j.carded.filter((k): k is string => typeof k === 'string') : [], lastQuestionsAt: typeof j.lastQuestionsAt === 'string' ? j.lastQuestionsAt : null,
      ...(j.kpi ? { kpi: j.kpi } : {}), ...(j.lastRead ? { lastRead: j.lastRead } : {}) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { carded: [], lastQuestionsAt: null };
    throw error;
  }
}
export function writeObligationState(home: string, st: ObligationState): void {
  if (!existsSync(home)) mkdirSync(home, { recursive: true });
  const tmp = join(home, `${STATE_FILE}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(st, null, 2)}\n`);
  renameSync(tmp, join(home, STATE_FILE));
}

// ── decide ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type ObligationStep =
  | { readonly action: 'prep-card'; readonly target: string; readonly item: ObligationItem; readonly rung: number; readonly left: number }
  | { readonly action: 'overdue-card'; readonly target: string; readonly item: ObligationItem; readonly left: number }
  | { readonly action: 'questions'; readonly target: string; readonly items: readonly ObligationItem[] };

export const prepKey = (it: ObligationItem, rung: number): string => `prep:${it.id}:${it.due}:D-${rung}`;
export const overdueKey = (it: ObligationItem): string => `overdue:${it.id}:${it.due}`;

/** This tick's cards (not yet posted) and the KPI. Pure. */
export function decideObligations(items: readonly ObligationItem[], st: ObligationState, pack: ObligationPack, p: ObligationPolicy, now: Date): { steps: ObligationStep[]; kpi: ObligationKpi; today: string } {
  const today = dayOf(now, p.dayOffsetMin);
  const open = items.filter(it => !pack.doneStatuses.has(it.status));
  const steps: ObligationStep[] = [];
  let missed = 0; let inside = 0; let ready = 0;
  for (const it of open) {
    if (it.due === null) continue;
    const left = daysLeft(it.due, today);
    if (left < 0) {
      missed += 1;
      if (!st.carded.includes(overdueKey(it))) steps.push({ action: 'overdue-card', target: overdueKey(it), item: it, left });
      continue;
    }
    const rung = rungOf(left, p.rungs);
    if (rung !== null && !st.carded.includes(prepKey(it, rung))) steps.push({ action: 'prep-card', target: prepKey(it, rung), item: it, rung, left });
    if (left <= p.midDays) {
      inside += 1;
      const carded = p.rungs.filter(r => r <= p.midDays).some(r => st.carded.includes(prepKey(it, r)) || (r === rung && steps.some(s => s.target === prepKey(it, r))));
      if (carded || pack.humanStatuses.has(it.status)) ready += 1;
    }
  }
  const unknown = open.filter(it => it.due === null);
  const last = st.lastQuestionsAt ? Date.parse(st.lastQuestionsAt) : Number.NaN;
  const due = !Number.isFinite(last) || now.getTime() - last >= p.questionEveryDays * DAY_MS;
  if (unknown.length && due && !st.carded.includes(`questions:${today}`)) steps.push({ action: 'questions', target: `questions:${today}`, items: unknown });
  return { steps, today, kpi: { deadline_missed: missed, d7_ready_pct: inside ? Math.round((ready * 100) / inside) : 100 } };
}

// ── cards (local mail to the L0 · never mirrored) ──────────────────────────────────────────────────────────────────────
const PRIVATE = '비공개 — 원문·번호를 외부로 옮기지 않는다 · 외부 전달은 OP 승인 범위에서만';
const list = (xs: readonly string[], none: string): string => (xs.length ? xs.map((x, i) => `  ${i + 1}. ${x}`).join('\n') : `  (${none})`);

export function prepCard(name: string, it: ObligationItem, rung: number, left: number): string {
  return [
    `[${name} → OP · 사람 단계 필요 · D-${rung}] ${it.id} ${it.title}`,
    `기한 ${it.due} (D-${left}) · 상태 ${it.status} · 주기 ${it.cycle} · 담당 ${it.owner || '?'}`,
    '근거 서류 (읽기만 · 원본 수정 없음):',
    list(it.docs, '근거 경로 없음 — 원장에 근거부터'),
    '사람 단계 (순서대로 · 로그인·서명·결제·제출은 사람만):',
    list(it.humanSteps, '사람 단계 미기재 — 원장에 순서부터'),
    '끝나면: 원장 status·receipt 를 영수 경로와 함께 갱신 → 다음 틱이 닫는다',
    PRIVATE,
  ].join('\n');
}

export function overdueCard(name: string, it: ObligationItem, left: number): string {
  return [
    `[${name} → OP · 기한 지남] ${it.id} ${it.title}`,
    `기한 ${it.due} 이 ${-left}일 지났는데 원장 상태가 ${it.status} — 실제 처리 여부(영수)를 확인해 원장에 적어 달라`,
    '근거 서류:', list(it.docs, '없음'),
    PRIVATE,
  ].join('\n');
}

export function questionsCard(name: string, items: readonly ObligationItem[], everyDays: number): string {
  return [
    `[${name} → OP · 확인 질문 묶음 · ${everyDays}일 1회] 기한 미확정 ${items.length}건`,
    ...items.map((it, i) => `${i + 1}. ${it.id} ${it.title}${it.problem ? ` (${it.problem})` : ''}\n   확인할 것: ${it.humanSteps.join(' → ') || '(원장에 질문 없음)'}\n   근거: ${it.docs.join(' · ') || '(없음)'}`),
    '답이 오면 원장 due 를 근거와 함께 적는다(날짜 추측 금지) — 확정된 항목만 D-30·D-7·D-1 준비 카드로 바뀐다',
    PRIVATE,
  ].join('\n');
}
