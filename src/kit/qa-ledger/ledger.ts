// kit/qa-ledger — ONE question ⊕ answer ledger, read from the ledgers that already exist (QA-LEDGER-3H-RETRO · 대표 11-30 09:3x
// «질문이 생기는 것은 체계 전체의 중요 신호 · 질문과 답을 차곡차곡 모아 3시간마다 Bloom 4·5 단계 회고»).
//
// S: a question in the federation is written in six places — ✋ NEED HUMAN mail (msg refs block:/reason:), `eln work block`
//    rows (steward/cell-blocks.jsonl · kind question/receipt/decision), mail kind question (and decision requests up the
//    ladder), the judge butler's sign refusals (loop-agents/judge-butler/cases.jsonl), the land graph's refusals
//    (land-graph/ledger.jsonl) and what reaches COS. Their answers live in four more (hand-outcome rows · replies ·
//    steward/block-answers.jsonl · block resume rows · a later sign / landed event).
// C: «질문이 안 생기는 구조가 최고 · ✋ 하나 = 상류 구멍 하나» needs the questions COUNTED BY SHAPE across all of them; a new
//    store would be a seventh copy (오컴 — 새 저장소 금지).
// A: a VIEW: this pure module joins rows the callers read (ledger-live.ts reads the live files) into one row shape
//    {id · source · from → to · cause (structured code) · cell/PR · answer {by · subject seat|COS|DOC|auto · how} · wait ·
//    unanswered}. No text classification: the cause is a structured field of the source row (reason:<code> · block kind ⊕
//    about · mail kind ⊕ ladder roles · land refusal cls · judge case kind); a row without one says so (`cause` ends `:-`).
// 세 얼굴: 관측 = `eln qa ledger [--since 3h] [--json]` / 판단 근거 = the source rows' own fields (no LLM · no regex over bodies)
//          / 수복과 인계 = an unreadable source contributes zero rows and is named in `sources[].error` (never a silent 0).

export type QaSource = 'hand' | 'block' | 'mail' | 'judge' | 'land';
/** Who answered: a person/agent seat · the chief of staff (COS) · the docs/knowledge answerer (DOC*) · a fixed table / machine. */
export type AnswerSubject = 'seat' | 'COS' | 'DOC' | 'auto';

export interface QaAnswer {
  readonly at: string;
  readonly by: string;
  readonly subject: AnswerSubject;
  /** how it was answered — the source's own code (hand-outcome:resolve · reply · block pattern A/B/manual/touch · resume reason · sign · landed) */
  readonly how: string;
  /** the block table rule the answer applied — `<pattern>-<action>` (A-release · B-proceed …) when the answer row names a table
   *  pattern letter (A–F · G from #41200 · any one capital letter — the table in force decides which exist: apply.ts promotes only
   *  when the table has that pattern-action's answer sentence); absent for a free answer (manual · resume · reply). */
  readonly rule?: string;
}

export interface QaRow {
  /** stable id: `<source>:<native id>` (msg:<id> · block:<version>/<cell>/<at> · judge:<cell>@<at> · land:<pr>@<at>) */
  readonly id: string;
  readonly source: QaSource;
  readonly at: string;
  readonly from: string;
  readonly to: string;
  /** AUTHOR-RESOLVE: how `to` was found (kit/writer-seat basis ⊕ path · the case id · finisher) — absent on sources that carry
   *  their recipient (mail · ✋ · block); `AUTHOR` only for a legacy row that recorded no recipient */
  readonly toPath?: string;
  /** the structured shape key (L4 groups by it) — `<source>:<code>[:<sub>]` */
  readonly cause: string;
  readonly cell?: string;
  /** the cell family (first dash-separated token — HAND-ANSWER-MEMORY → HAND) */
  readonly cellGroup?: string;
  readonly pr?: number;
  readonly answer: QaAnswer | null;
  /** minutes from question to answer (null when unanswered) */
  readonly waitMin: number | null;
  /** closed without an answer (clock release · cell closed · escalated away) — the code, else absent */
  readonly closedWithout?: string;
  readonly unanswered: boolean;
  /** one-line excerpt for the retro's evidence column (never used to classify) */
  readonly text: string;
}

export interface QaSourceReport { readonly source: QaSource; readonly rows: number; readonly error?: string }
export interface QaLedger { readonly since: string; readonly until: string; readonly rows: readonly QaRow[]; readonly sources: readonly QaSourceReport[] }

// ── classifiers (structural) ────────────────────────────────────────────────────────────────────────────────────────

export interface SubjectRules {
  /** the chief-of-staff addresses (COS ⊕ its old voice) */
  readonly cos: readonly string[];
  /** address prefixes of the docs/knowledge answerer */
  readonly docPrefixes: readonly string[];
  /** machine addresses (loop units · graph doors — kit/mail-route/system-senders) */
  readonly machines: ReadonlySet<string>;
}

export function answerSubject(by: string, rules: SubjectRules, auto = false): AnswerSubject {
  const b = by.trim().toUpperCase();
  if (rules.cos.includes(b)) return auto ? 'auto' : 'COS';
  if (rules.docPrefixes.some(p => b.startsWith(p))) return 'DOC';
  if (auto || rules.machines.has(b)) return 'auto';
  return 'seat';
}

/** A seat's role family: HAND-01 → HAND · TC-H-CX-4 → TC-H-CX · OP → OP (trailing number segments dropped). */
export function roleOf(seat: string): string {
  const parts = seat.trim().toUpperCase().split('-');
  while (parts.length > 1 && /^\d+$/u.test(parts[parts.length - 1]!)) parts.pop();
  return parts.join('-');
}

export const cellGroupOf = (cell: string | undefined): string | undefined => cell ? cell.split('-')[0]!.toUpperCase() : undefined;

const minutesBetween = (a: string, b: string): number | null => {
  const d = Date.parse(b) - Date.parse(a);
  return Number.isFinite(d) ? Math.max(0, Math.round(d / 60_000)) : null;
};
const oneLine = (s: string | undefined, n = 140): string => (s ?? '').replace(/\s+/gu, ' ').trim().slice(0, n);

function row(base: Omit<QaRow, 'waitMin' | 'unanswered' | 'cellGroup'> & { readonly cellGroup?: string }): QaRow {
  const waitMin = base.answer ? minutesBetween(base.at, base.answer.at) : null;
  const cellGroup = base.cellGroup ?? cellGroupOf(base.cell);
  return { ...base, ...(cellGroup ? { cellGroup } : {}), waitMin, unanswered: base.answer === null && !base.closedWithout };
}

// ── ✋ hands ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface HandInput {
  readonly id: number; readonly at: string; readonly from: string; readonly to: string; readonly reason: string;
  readonly blockId?: string; readonly cell?: string; readonly body: string;
  /** the chain outcome: resolve/reject row · a reply that does not keep it waiting · an escalation forward */
  readonly outcome?: { readonly at: string; readonly by: string; readonly how: 'resolve' | 'reject' | 'reply' | 'escalate'; readonly auto?: boolean } | null;
}

export function handRows(hands: readonly HandInput[], rules: SubjectRules): QaRow[] {
  return hands.map(h => {
    const o = h.outcome ?? null;
    const answered = o && o.how !== 'escalate';
    return row({
      id: `msg:${h.id}`, source: 'hand', at: h.at, from: h.from, to: h.to, cause: `hand:${h.reason || '-'}`,
      ...(h.cell ? { cell: h.cell } : {}),
      answer: answered ? { at: o.at, by: o.by, subject: answerSubject(o.by, rules, o.auto), how: `hand-outcome:${o.how}` } : null,
      ...(o && o.how === 'escalate' ? { closedWithout: 'escalated' } : {}),
      text: oneLine(h.body),
    });
  });
}

// ── work blocks ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BlockInput {
  readonly op: 'block' | 'resume'; readonly at: string; readonly version: string; readonly cell: string; readonly by: string; readonly on: string;
  readonly reason?: string; readonly kind?: string; readonly about?: string; readonly mailId?: number; readonly park?: boolean;
}
export interface BlockAnswerInput {
  readonly at: string; readonly version: string; readonly cell: string; readonly blockAt: string; readonly by: string;
  readonly pattern: string; readonly action: string; readonly auto: boolean; readonly source: string;
}

/** Resume reasons that close a block WITHOUT an answer (the policy lists them · the code is the resume reason's head). */
export const DEFAULT_NO_ANSWER_RESUMES: readonly string[] = ['clock-release', 'cell-closed'];
/** Resume reasons that are an automatic (table) answer. */
export const DEFAULT_AUTO_RESUMES: readonly string[] = ['auto-answer'];

export function blockRows(input: {
  rows: readonly BlockInput[]; answers: readonly BlockAnswerInput[]; sinceMs: number; untilMs: number; kinds: readonly string[];
  noAnswerResumes?: readonly string[]; autoResumes?: readonly string[];
}, rules: SubjectRules): QaRow[] {
  const noAns = new Set(input.noAnswerResumes ?? DEFAULT_NO_ANSWER_RESUMES);
  const autoRes = new Set(input.autoResumes ?? DEFAULT_AUTO_RESUMES);
  const kinds = new Set(input.kinds);
  const ansByBlock = new Map<string, BlockAnswerInput>();
  for (const a of input.answers) { const k = `${a.version}\u0000${a.cell}\u0000${a.blockAt}`; if (!ansByBlock.has(k)) ansByBlock.set(k, a); }
  // resumes per (version, cell) sorted by time
  const resumes = new Map<string, BlockInput[]>();
  for (const r of input.rows) if (r.op === 'resume') { const k = `${r.version}\u0000${r.cell}`; (resumes.get(k) ?? resumes.set(k, []).get(k)!).push(r); }
  for (const list of resumes.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out: QaRow[] = [];
  for (const b of input.rows) {
    if (b.op !== 'block' || b.park) continue;
    const t = Date.parse(b.at);
    if (!(t >= input.sinceMs && t < input.untilMs)) continue;
    const kind = b.kind ?? '-';
    if (!kinds.has(kind)) continue;
    const ans = ansByBlock.get(`${b.version}\u0000${b.cell}\u0000${b.at}`);
    const res = (resumes.get(`${b.version}\u0000${b.cell}`) ?? []).find(r => Date.parse(r.at) > t);
    let answer: QaAnswer | null = null; let closedWithout: string | undefined;
    if (ans) {
      const rule = /^[A-Z]$/u.test(ans.pattern) && /^(release|proceed)$/u.test(ans.action) ? `${ans.pattern}-${ans.action}` : undefined;
      answer = { at: ans.at, by: ans.by, subject: answerSubject(ans.by, rules, ans.auto), how: `block-answer:${ans.pattern}`, ...(rule ? { rule } : {}) };
    }
    else if (res) {
      const head = (res.reason ?? '').split(':')[0]!.trim() || 'resume';
      if (noAns.has(head)) closedWithout = head;
      else if (res.by.toUpperCase() === b.by.toUpperCase() && !autoRes.has(head)) closedWithout = 'self-resume'; // the asker let go — nobody answered
      else answer = { at: res.at, by: res.by, subject: answerSubject(res.by, rules, autoRes.has(head)), how: `resume:${head}` };
    }
    out.push(row({
      id: `block:${b.version}/${b.cell}/${b.at}`, source: 'block', at: b.at, from: b.by, to: b.on,
      cause: `block:${kind}:${b.about ?? '-'}`, cell: b.cell, answer, ...(closedWithout ? { closedWithout } : {}),
      text: oneLine(b.reason),
    }));
  }
  return out;
}

// ── mail questions ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface MailInput {
  readonly id: number; readonly at: string; readonly from: string; readonly to: string; readonly kind: string;
  readonly intent?: string | null; readonly refs: readonly string[]; readonly body: string;
  /** the first reply (reply_to = id · or the same correlation id) from someone other than the sender */
  readonly reply?: { readonly at: string; readonly by: string; readonly refs?: readonly string[] } | null;
}

export const refValue = (refs: readonly string[], prefix: string): string | undefined => {
  const r = refs.find(x => x.startsWith(prefix));
  return r ? r.slice(prefix.length) : undefined;
};

export function mailRows(mails: readonly MailInput[], rules: SubjectRules): QaRow[] {
  return mails.map(m => {
    const cell = refValue(m.refs, 'cell:');
    const reply = m.reply ?? null;
    const autoRule = reply ? (reply.refs ?? []).some(r => r.startsWith('rule:') || r.startsWith('auto-answer')) : false;
    const toCos = rules.cos.includes(m.to.toUpperCase());
    return row({
      id: `msg:${m.id}`, source: 'mail', at: m.at, from: m.from, to: m.to,
      cause: `mail:${m.kind}${m.intent && m.intent !== 'request' ? `/${m.intent}` : ''}:${roleOf(m.from)}→${toCos ? 'COS' : roleOf(m.to)}`,
      ...(cell ? { cell } : {}),
      answer: reply ? { at: reply.at, by: reply.by, subject: answerSubject(reply.by, rules, autoRule), how: 'reply' } : null,
      text: oneLine(m.body),
    });
  });
}

// ── judge refusals (one question per cell: the first refusal in the window · answered by a later sign) ─────────────

export interface JudgeCaseInput {
  readonly code?: string;
  readonly at: string; readonly kind: string; readonly subject: string; readonly why?: string; readonly decidedBy?: string;
  /** AUTHOR-RESOLVE: the recipient the butler resolved (kit/writer-seat) — `to` · `toBasis` · `toPath` */
  readonly extra?: { readonly to?: unknown; readonly toBasis?: unknown; readonly toPath?: unknown } | null;
}
/** The placeholder a row gets when its source recorded no recipient (rows written before AUTHOR-RESOLVE). */
export const UNRESOLVED_TO = 'AUTHOR';
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function judgeRows(cases: readonly JudgeCaseInput[], input: { sinceMs: number; untilMs: number; refusedKinds: readonly string[]; signKinds: readonly string[]; owner?: string }, rules: SubjectRules): QaRow[] {
  const refused = new Set(input.refusedKinds); const sign = new Set(input.signKinds);
  const sorted = [...cases].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const first = new Map<string, JudgeCaseInput>();
  for (const c of sorted) {
    const t = Date.parse(c.at);
    if (refused.has(c.kind) && t >= input.sinceMs && t < input.untilMs && !first.has(c.subject)) first.set(c.subject, c);
  }
  const out: QaRow[] = [];
  for (const [cell, c] of first) {
    const t = Date.parse(c.at);
    const s = sorted.find(x => x.subject === cell && sign.has(x.kind) && Date.parse(x.at) > t);
    const by = (c.decidedBy ?? input.owner ?? 'JUDGE-BUTLER').toUpperCase();
    out.push(row({
      id: `judge:${cell}@${c.at}`, source: 'judge', at: c.at, from: by, to: str(c.extra?.to)?.toUpperCase() ?? UNRESOLVED_TO,
      ...(str(c.extra?.to) ? { toPath: `${str(c.extra?.toBasis) ?? '?'}: ${str(c.extra?.toPath) ?? '-'}` } : { toPath: 'legacy row (no recipient recorded)' }),
      cause: `judge:${c.code || c.kind}`, cell,
      answer: s ? { at: s.at, by: (s.decidedBy ?? by).toUpperCase(), subject: answerSubject(s.decidedBy ?? by, rules, true), how: `judge:${s.kind}` } : null,
      text: oneLine(c.why),
    }));
  }
  return out;
}

// ── land refusals (one question per PR × cls · answered by a later landed event) ──────────────────────────────────

export interface LandEventInput { readonly at: string; readonly pr?: number; readonly event?: string; readonly cls?: string; readonly why?: string; readonly head?: string; readonly autoMerge?: boolean }

/** AUTHOR-RESOLVE: the land graph's refusal case (cases/land-refusal.jsonl · id `pr-<n>-<cls>`) — its named owner and how it ended. */
export interface LandCaseInput {
  readonly owner: string; readonly why: string; readonly detectedAt: string;
  /** the resolving move, when the case is resolved (`owner-acted: …` = the owner pushed) */
  readonly resolved?: { readonly at: string; readonly why: string } | null;
}

export function landRows(events: readonly LandEventInput[], input: {
  sinceMs: number; untilMs: number; refusedEvents: readonly string[]; answerEvents: readonly string[]; door?: string;
  /** refusal cases by id `pr-<n>-<cls>` (absent = not read) */
  cases?: ReadonlyMap<string, LandCaseInput>;
  /** classes the graph retries itself (land-steward incident.skip) — the question is the graph's own, no seat's */
  selfClasses?: readonly string[];
}, rules: SubjectRules): QaRow[] {
  const refused = new Set(input.refusedEvents); const ans = new Set(input.answerEvents);
  const sorted = [...events].filter(e => typeof e.pr === 'number').sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const first = new Map<string, LandEventInput>();
  for (const e of sorted) {
    const t = Date.parse(e.at);
    if (refused.has(e.event ?? '') && t >= input.sinceMs && t < input.untilMs) { const k = `${e.pr}\u0000${e.cls ?? '-'}`; if (!first.has(k)) first.set(k, e); }
  }
  const door = (input.door ?? 'LAND-GRAPH').toUpperCase();
  const out: QaRow[] = [];
  for (const e of first.values()) {
    const t = Date.parse(e.at);
    const a = sorted.find(x => x.pr === e.pr && ans.has(x.event ?? '') && Date.parse(x.at) > t);
    // AUTHOR-RESOLVE — who the refusal asks: the finisher (a conflict the graph merges itself) · the graph (its own retry class) ·
    // the case's named owner (refusal-incident → kit/writer-seat) · AUTHOR only when none of them recorded anything
    const caseId = `pr-${e.pr}-${e.cls ?? '-'}`;
    const kase = input.cases?.get(caseId);
    let to = UNRESOLVED_TO; let toPath = 'no refusal case recorded';
    let answer: QaAnswer | null = a ? { at: a.at, by: door, subject: answerSubject(door, rules, true), how: `land:${a.event}` } : null;
    // SELF-RETRY-ANSWER (QA-UP-LAND-GH-ERROR): a self-retry refusal (incident.skip — the graph's own question, `to` = door)
    // is answered by the graph's own NEXT row for that PR which is not the same refusal again — a decision · a landing · a
    // notice · another class all prove the read recovered and the graph re-decided. Only a PR whose every later row repeats
    // the same refusal (the error never cleared) stays unanswered.
    const selfRetry = !answer && !!e.cls && !!input.selfClasses?.includes(e.cls);
    if (selfRetry) {
      const later = sorted.find(x => x.pr === e.pr && Date.parse(x.at) > t && !(refused.has(x.event ?? '') && (x.cls ?? '-') === (e.cls ?? '-')));
      if (later) answer = { at: later.at, by: door, subject: answerSubject(door, rules, true), how: `land:${later.event ?? 'row'}` };
    }
    if (e.autoMerge) { to = door; toPath = 'finisher (smart refresh · the graph merges main itself)'; }
    else if (e.cls && input.selfClasses?.includes(e.cls)) { to = door; toPath = `graph retry (incident.skip ${e.cls})`; }
    else if (kase) {
      to = kase.owner.toUpperCase(); toPath = `case ${caseId} · ${oneLine(kase.why, 160)}`;
      const r = kase.resolved;
      if (!answer && r && Date.parse(r.at) >= t) {
        const owner = r.why.startsWith('owner-acted');
        answer = { at: r.at, by: owner ? to : door, subject: owner ? answerSubject(to, rules) : answerSubject(door, rules, true), how: `case:${r.why.split(/[:(]/u)[0]!.trim()}` };
      }
    }
    out.push(row({
      id: `land:${e.pr}@${e.at}`, source: 'land', at: e.at, from: door, to, toPath, cause: `land:${e.cls ?? '-'}`, pr: e.pr!,
      answer,
      text: oneLine(e.why),
    }));
  }
  return out;
}

// ── the view ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Merge source rows into one ledger (newest last · one row per id — the first source to claim an id keeps it). */
export function buildLedger(since: string, until: string, parts: ReadonlyArray<{ source: QaSource; rows: readonly QaRow[]; error?: string }>): QaLedger {
  const seen = new Set<string>(); const rows: QaRow[] = [];
  for (const p of parts) for (const r of p.rows) if (!seen.has(r.id)) { seen.add(r.id); rows.push(r); }
  rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { since, until, rows, sources: parts.map(p => ({ source: p.source, rows: p.rows.length, ...(p.error ? { error: p.error } : {}) })) };
}

/** `--since 3h` · `90m` · `1d` · an ISO time → epoch ms. */
export function parseSince(spec: string, nowMs: number): number {
  const m = /^(\d+(?:\.\d+)?)\s*([mhd])$/u.exec(spec.trim());
  if (m) return nowMs - Number(m[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000 } as const)[m[2] as 'm' | 'h' | 'd'];
  const t = Date.parse(spec);
  if (Number.isFinite(t)) return t;
  throw new Error(`--since: ${JSON.stringify(spec)} is not 3h · 90m · 1d or an ISO time`);
}
