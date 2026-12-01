// kit/qa-ledger · apply — the retro → apply loop (QA-RETRO-APPLY · 대표 12-01 09:1x «OP 의 가장 큰 책임 = 조직·KPI 진단과 조정»).
// Pure (no I/O · `now` passed in); the graph body (loop-agent/v3/qa-retro-kind.ts) reads/appends the ledger and runs the doors.
//
// S: 12-01 24h — 질문 2366 · 착지 75 · 질문/착지 31.5 (기준 15) · 승격된 규칙 0. The retro ran every 4h and wrote «고정 답 승격 제안 N» ·
//    «상류 칸 제안 → BRD» · «하루 회고 안건» — and nothing applied them.
// C: root — the prescriptions stopped at promotions.jsonl and «proposal» mail: there was no door from the retro to the runtime table,
//    and the ✋ shapes' «same answer» was only «a seat resolved» (hand-outcome:resolve — no answer content a table could hold).
// Q: which prescriptions can a machine apply safely, and how does the rest reach the one who must decide (A = OP)?
// A: one ledger (<retro_dir>/applied.jsonl) with a row per act:
//      promote — a block shape whose answers name ONE table rule (pattern-action) ≥ apply.same_rule_share_min, ≥ promote_min rows,
//                ≥ evidence_min ids, the rule's answer sentence exists, the table lacks it, never revoked → the steward's override
//                (`blockAnswerPromoted.rules` · rewritten from this ledger every retro) answers it from then on
//      revoke  — `eln qa revoke <shape> <why>` (same ledger) → out of the override at once
//      cell    — an upstream cell registered on the active board (or why not)
//      deliver — the daily's org·KPI agenda delivered to OP as a decision (refs qa-agenda:<date>:<key>)
//      signal  — agenda past apply.overdue_windows windows without OP's seat-recorded decision → one OP KPI (반응·책임) signal
// 세 얼굴: 관측 = the page's «적용» section ⊕ `eln qa rules` / 판단 근거 = the source rows' structured rule code (QaAnswer.rule) ⊕ the
//          table in force / 수복과 인계 = the override is re-derived every retro (a lost write heals) · a refused apply names why on the page
//          and the shape stays an OP agenda item.
import { createHash } from 'node:crypto';
import type { QaRow } from './ledger.js';
import type { AgendaItem, Promotion } from './retro.js';
import type { QaRetroPolicy } from './policy.js';

export interface TableRule { readonly pattern: string; readonly when: Readonly<Record<string, string | boolean>>; readonly action: string }
/** The block table in force (built-in ⊕ override) — its rules and the answer sentence keys (`A-release` …). */
export interface BlockTable { readonly rules: readonly TableRule[]; readonly answers: readonly string[] }

export type ApplyRow =
  | { readonly op: 'promote'; readonly at: string; readonly slot: string; readonly cause: string; readonly rule: TableRule; readonly share: number; readonly count: number;
      readonly before: { readonly count: number; readonly seat: number; readonly auto: number }; readonly ids: readonly string[] }
  | { readonly op: 'revoke'; readonly at: string; readonly cause: string; readonly by: string; readonly why: string }
  | { readonly op: 'cell'; readonly at: string; readonly slot: string; readonly id: string; readonly cause: string; readonly owner: string; readonly result: 'added' | 'exists' | 'refused' | 'failed'; readonly why?: string; readonly version?: string }
  | { readonly op: 'deliver'; readonly at: string; readonly date: string; readonly to: string; readonly mail: number | string | null | false; readonly items: ReadonlyArray<{ readonly ref: string; readonly kind: string; readonly text: string }> }
  | { readonly op: 'signal'; readonly at: string; readonly slot: string; readonly to: string; readonly refs: readonly string[]; readonly mail: number | string | null | false };

export interface ApplyDecision { readonly promote: Array<Extract<ApplyRow, { op: 'promote' }>>; readonly skipped: Array<{ readonly cause: string; readonly why: string }> }

const sameRule = (a: TableRule, b: TableRule): boolean => a.pattern === b.pattern && a.action === b.action
  && JSON.stringify(Object.entries(a.when).sort()) === JSON.stringify(Object.entries(b.when).sort());

/** `block:<kind>:<about>` ⊕ `A-release` → the table rule (about «-» = no about field → kind only). Null for any other source. */
export function ruleOfShape(cause: string, rule: string): TableRule | null {
  const [src, kind, about] = cause.split(':');
  const [pattern, action] = rule.split('-');
  if (src !== 'block' || !kind || kind === '-' || !pattern || !action) return null;
  return { pattern, action, when: { kind, ...(about && about !== '-' ? { about } : {}) } };
}

/** The rules in force from the ledger: the last promote/revoke row per shape wins. */
export function activePromotions(rows: readonly ApplyRow[]): Array<Extract<ApplyRow, { op: 'promote' }>> {
  const last = new Map<string, ApplyRow>();
  for (const r of rows) if (r.op === 'promote' || r.op === 'revoke') last.set(r.cause, r);
  return [...last.values()].filter((r): r is Extract<ApplyRow, { op: 'promote' }> => r.op === 'promote');
}

/** Which of this retro's promotion proposals the machine applies now (and why the others stay with OP). */
export function decideApply(input: { proposals: readonly Promotion[]; rows: readonly QaRow[]; ledger: readonly ApplyRow[]; table: BlockTable; policy: QaRetroPolicy; slot: string; now: Date }): ApplyDecision {
  const { policy: p } = input;
  const active = new Set(activePromotions(input.ledger).map(r => r.cause));
  const revoked = new Set(input.ledger.filter(r => r.op === 'revoke').map(r => r.cause));
  const promote: ApplyDecision['promote'] = []; const skipped: ApplyDecision['skipped'] = [];
  for (const prop of input.proposals) {
    if (active.has(prop.cause)) continue;
    const rows = input.rows.filter(r => r.cause === prop.cause);
    const answered = rows.filter(r => r.answer);
    const tally = new Map<string, number>();
    for (const r of answered) if (r.answer!.rule) tally.set(r.answer!.rule, (tally.get(r.answer!.rule) ?? 0) + 1);
    const top = [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    const share = top && answered.length ? top[1] / answered.length : 0;
    const rule = top ? ruleOfShape(prop.cause, top[0]) : null;
    const ids = rows.slice(-p.apply.evidenceMin).map(r => r.id);
    const why = revoked.has(prop.cause) ? '한 번 해제된 꼴 — 다시 정하는 것은 OP'
      : !rule ? `답이 표 규칙이 아니다(«${prop.answer}» = 자유 답 · 표에 옮길 답 내용이 없다) → 하루 회고 안건(OP)`
      : share < p.apply.sameRuleShareMin ? `같은 표 규칙 ${Math.round(share * 100)}% < ${Math.round(p.apply.sameRuleShareMin * 100)}%`
      : rows.length < p.retro.promoteMin ? `${rows.length}회 < ${p.retro.promoteMin}회`
      : ids.length < p.apply.evidenceMin ? `근거 ${ids.length} < ${p.apply.evidenceMin}`
      : !input.table.answers.includes(`${rule.pattern}-${rule.action}`) ? `표에 답 문장 ${rule.pattern}-${rule.action} 이 없다`
      : input.table.rules.some(t => sameRule(t, rule)) ? '같은 규칙이 이미 표에 있다(표가 왜 못 맞췄는지 = 구조 필드 문제)'
      : null;
    if (why) { skipped.push({ cause: prop.cause, why }); continue; }
    promote.push({ op: 'promote', at: input.now.toISOString(), slot: input.slot, cause: prop.cause, rule: rule!, share: Math.round(share * 100) / 100, count: rows.length,
      before: { count: rows.length, seat: answered.filter(r => r.answer!.subject !== 'auto').length, auto: answered.filter(r => r.answer!.subject === 'auto').length }, ids });
  }
  return { promote, skipped };
}

/** «승격 효과» — per rule in force from an EARLIER retro (`ledger` = the rows before this tick · a rule promoted at the end of the
 *  last window acts on this one): the shape's rows now (answered by the table vs in front of a person). */
export function effectLines(ledger: readonly ApplyRow[], rows: readonly QaRow[], slot: string): string[] {
  return activePromotions(ledger).filter(r => r.slot < slot).map(r => {
    const now = rows.filter(x => x.cause === r.cause);
    const auto = now.filter(x => x.answer?.subject === 'auto').length;
    const person = now.length - auto;
    return `\`${r.cause}\` (규칙 ${r.rule.pattern}-${r.rule.action} · 적용 ${r.slot}) — 적용 전 창 ${r.before.count}건(사람 답 ${r.before.seat}) → 이번 창 ${now.length}건(표 답 ${auto} · 사람 앞 ${person})`;
  });
}

/** The override document's rules (the whole set in force — written every retro). */
export const overlayRules = (ledger: readonly ApplyRow[]): TableRule[] => activePromotions(ledger).map(r => ({ pattern: r.rule.pattern, when: r.rule.when, action: r.rule.action }));

/** A stable key per agenda item: kpi items by metric (the numbers change every window) · org items by their ref. */
export function agendaKeyOf(a: AgendaItem): string {
  const base = a.kind === 'kpi' ? `kpi:${a.text.replace(/^KPI 기준 밖 — /u, '').replace(/\s+\d[\s\S]*$/u, '')}` : `org:${a.refs[0] ?? a.text}`;
  return createHash('sha256').update(base).digest('hex').slice(0, 8);
}

/** The day's agenda as decision items (one per key · latest text) — refs `qa-agenda:<date>:<key>` · minus the ones OP decided. */
export function decisionItems(agenda: readonly AgendaItem[], date: string, decided: ReadonlySet<string>): Array<{ ref: string; kind: string; text: string }> {
  const byKey = new Map<string, AgendaItem>();
  for (const a of agenda) byKey.set(agendaKeyOf(a), a);
  return [...byKey].map(([k, a]) => ({ ref: `qa-agenda:${date}:${k}`, kind: a.kind, text: a.text })).filter(i => !decided.has(i.ref));
}

/** Delivered agenda refs past `overdueMs` with no OP decision and no earlier signal. */
export function overdueRefs(ledger: readonly ApplyRow[], decided: ReadonlySet<string>, nowMs: number, overdueMs: number): string[] {
  const signaled = new Set(ledger.flatMap(r => r.op === 'signal' ? r.refs : []));
  const out: string[] = [];
  for (const r of ledger) {
    if (r.op !== 'deliver' || r.mail === false || nowMs - Date.parse(r.at) < overdueMs) continue;
    for (const i of r.items) if (!decided.has(i.ref) && !signaled.has(i.ref) && !out.includes(i.ref)) out.push(i.ref);
  }
  return out;
}

/** The OP decision mail (kind decision · wake-now) — one per daily · each item carries its ref and the one record command. */
export function decisionMailOf(date: string, file: string, items: ReadonlyArray<{ ref: string; kind: string; text: string }>, overdueH: number): string {
  return [
    `[COS · OP 결정 대기 · 조직·KPI 하루 회고 ${date}] 안건 ${items.length} — 처방 적용 A = OP · ${overdueH}시간 안에 결정 기록이 없으면 OP KPI(반응·책임) 감점 신호 · ${file}`,
    ...items.map((i, n) => `${n + 1}. [${i.kind}] ${i.text} — ${i.ref}`),
    `결정 기록(안건마다 한 줄): eln decisions record-seat --seat OP --title '<안건>' --decision '<채택·보류·기각 + 무엇을 바꿨나>' --delegation 'qa-retro 처방 적용 A=OP' --ref <qa-agenda:…>`,
  ].join('\n');
}

export function signalMailOf(slot: string, refs: readonly string[], overdueH: number): string {
  return `[COS · OP KPI 신호 · 반응·책임 · qa-retro ${slot}] 조직·KPI 안건 ${refs.length}건이 배달 뒤 ${overdueH}시간 넘게 결정 기록 없음 — ${refs.join(' · ')} (같은 안건은 다시 안 보낸다)`;
}

/** The page's «적용» section. */
export function renderApply(input: { effects: readonly string[]; applied: ReadonlyArray<Extract<ApplyRow, { op: 'promote' }>>; skipped: ApplyDecision['skipped']; cells: ReadonlyArray<Extract<ApplyRow, { op: 'cell' }>>; overlay: string | null; overdue: readonly string[]; active: number }): string {
  return [
    '### 적용 (처방 → 규칙·칸·OP 결정 · A = OP · R = COS)',
    `**승격 효과** (적용 중 규칙 ${input.active})`,
    ...(input.effects.length ? input.effects.map(l => `- ${l}`) : ['- 지난 창까지 적용된 규칙 없음']),
    `**자동 승격 ${input.applied.length}**${input.overlay ? ` — 덮어쓰기 실패: ${input.overlay}` : ''}`,
    ...input.applied.map(a => `- \`${a.cause}\` → 표 규칙 ${a.rule.pattern}-${a.rule.action} when ${JSON.stringify(a.rule.when)} · 같은 규칙 ${Math.round(a.share * 100)}% · ${a.count}회 · 근거 ${a.ids.join(' ')} · 해제 = eln qa revoke '${a.cause}' <이유>`),
    ...input.skipped.map(s => `- 자동 승격 안 함 \`${s.cause}\` — ${s.why}`),
    `**상류 칸 ${input.cells.filter(c => c.result === 'added').length} 등록**`,
    ...input.cells.map(c => `- ${c.id} (주인 ${c.owner}) — ${c.result === 'added' ? `판 ${c.version} 에 등록` : c.result === 'exists' ? '이미 판에 있음' : `${c.result}: ${c.why ?? ''}`}`),
    ...(input.overdue.length ? [`**OP 결정 지연 신호** — ${input.overdue.join(' · ')}`] : []),
    '',
  ].join('\n');
}
