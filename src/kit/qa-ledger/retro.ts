// kit/qa-ledger · retro — the 4-hour signal/question retro and the 21:00 daily org/KPI retro over the QA ledger (pure · no I/O ·
// `now` passed in). 대표 11-30 09:3x «3시간마다 Bloom 4·5» · 09:4x «OP 체계 회의 입력 다섯 줄» · 09:5x «4h = 신호·질문 · 조직·KPI 는
// 하루 회고 안건으로 쌓기만 · 21:00 하루 회고» · 10:0x «3h → 4h».
//
// L4 반복 꼴  = rows grouped by the structured cause (top N) with who asked · who answered · how · unanswered · p50
// L5 지렛대   = per top shape: rows that vanish with it (share of all) · the blocked askers · the seats writing the answers
// L6 가설     = structural signals → one hypothesis line each (no field · no owner · a fixed answer without a table · skipping the
//               coordinator) — numbers and the choice of hypothesis are deterministic; an optional LLM only rewrites L5·L6 SENTENCES
// 행동        = promotion proposals (same shape ≥ promote_min · one answer ≥ same_answer_share_min · not already auto) ⊕ upstream
//               cell proposals (a shape mostly ending without an answer · cell-door lint passes · synthetic doneProof) ⊕ the COS card
//               (five «체계 회의» lines) ⊕ agenda rows for the daily (조직·KPI)
import type { QaLedger, QaRow } from './ledger.js';
import { loadLiaisonMap } from '../liaison/index.js';
import type { QaRetroPolicy } from './policy.js';

export interface QaPattern {
  readonly cause: string;
  readonly source: string;
  readonly count: number;
  readonly answered: number;
  readonly unanswered: number;
  readonly closedWithout: number;
  readonly waitP50: number | null;
  /** the most common answer «subject/how» and its share of the answered rows */
  readonly topAnswer: { readonly key: string; readonly subject: string; readonly share: number } | null;
  /** answer writers (by seat) — most first */
  readonly answerers: ReadonlyArray<readonly [string, number]>;
  /** askers by role — most first */
  readonly askers: ReadonlyArray<readonly [string, number]>;
  readonly recipients: ReadonlyArray<readonly [string, number]>;
  readonly ids: readonly string[];
  /** rows that name a cell (cell:<ID> ref or the source's own cell) */
  readonly cells: number;
}

export interface QaKpi {
  readonly questions: number;
  /** Hand questions only; null when the hand source could not be read. */
  readonly handQuestions: number | null;
  readonly lands: number | null;
  readonly questionsPerLand: number | null;
  readonly waitP50: number | null;
  readonly unansweredShare: number | null;
  /** unanswered ⊕ closed without an answer */
  readonly noAnswerShare: number | null;
  readonly promotedRules: number;
}

export interface Promotion { readonly cause: string; readonly count: number; readonly answer: string; readonly share: number; readonly answerers: string; readonly target: string; readonly line: string }
export interface UpstreamCell { readonly id: string; readonly cause: string; readonly count: number; readonly owner: string; readonly title: string; readonly body: string; readonly doneProof: { readonly universe: string; readonly command: string } }
export interface AgendaItem { readonly at: string; readonly retro: string; readonly kind: 'kpi' | 'org'; readonly text: string; readonly refs: readonly string[] }

export interface QaRetro {
  readonly slot: string;            // YYYYMMDD-HH (local)
  readonly window: { readonly since: string; readonly until: string; readonly hours: number };
  readonly kpi: QaKpi;
  readonly kpiBreaches: readonly string[];
  readonly patterns: readonly QaPattern[];
  readonly leverage: readonly string[];
  readonly hypotheses: readonly string[];
  readonly promotions: readonly Promotion[];
  readonly upstream: readonly UpstreamCell[];
  /** the five «OP 체계 회의 입력» lines (①–⑤) */
  readonly meeting: readonly string[];
  readonly agenda: readonly AgendaItem[];
  readonly sources: QaLedger['sources'];
}

const p50 = (xs: readonly number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)]!;
};
const tally = (xs: readonly string[]): Array<[string, number]> => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
};
const pct = (n: number, d: number): string => d > 0 ? `${Math.round((n / d) * 100)}%` : '—';
const top = (t: ReadonlyArray<readonly [string, number]>, n = 3): string => t.slice(0, n).map(([k, v]) => `${k} ${v}`).join(' · ') || '—';
const roleOfSeat = (s: string): string => { const p = s.toUpperCase().split('-'); while (p.length > 1 && /^\d+$/u.test(p[p.length - 1]!)) p.pop(); return p.join('-'); };

/** L4 — rows grouped by cause, most first. */
export function patternsOf(rows: readonly QaRow[]): QaPattern[] {
  const groups = new Map<string, QaRow[]>();
  for (const r of rows) (groups.get(r.cause) ?? groups.set(r.cause, []).get(r.cause)!).push(r);
  const out: QaPattern[] = [];
  for (const [cause, rs] of groups) {
    const answered = rs.filter(r => r.answer);
    const keys = tally(answered.map(r => `${r.answer!.subject}/${r.answer!.how}`));
    const first = keys[0];
    out.push({
      cause, source: rs[0]!.source, count: rs.length, answered: answered.length,
      unanswered: rs.filter(r => r.unanswered).length, closedWithout: rs.filter(r => r.closedWithout).length,
      waitP50: p50(rs.flatMap(r => r.waitMin === null ? [] : [r.waitMin])),
      topAnswer: first ? { key: first[0], subject: first[0].split('/')[0]!, share: first[1] / answered.length } : null,
      answerers: tally(answered.map(r => r.answer!.by.toUpperCase())),
      askers: tally(rs.map(r => roleOfSeat(r.from))),
      recipients: tally(rs.map(r => r.to.toUpperCase())),
      ids: rs.slice(-3).map(r => r.id), cells: rs.filter(r => r.cell).length,
    });
  }
  return out.sort((a, b) => b.count - a.count || a.cause.localeCompare(b.cause));
}

export function kpiOf(ledger: QaLedger, lands: number | null, promotedRules: number): QaKpi {
  const rows = ledger.rows; const n = rows.length;
  const un = rows.filter(r => r.unanswered).length; const cw = rows.filter(r => r.closedWithout).length;
  const handSource = ledger.sources.find(s => s.source === 'hand');
  const handQuestions = !handSource || handSource.error ? null : rows.filter(r => r.source === 'hand').length;
  return {
    questions: n, handQuestions, lands, questionsPerLand: handQuestions !== null && lands !== null && Number.isFinite(lands) && lands > 0 ? Math.round((handQuestions / lands) * 10) / 10 : null,
    waitP50: p50(rows.flatMap(r => r.waitMin === null ? [] : [r.waitMin])),
    unansweredShare: n ? un / n : null, noAnswerShare: n ? (un + cw) / n : null, promotedRules,
  };
}

export function kpiBreachesOf(k: QaKpi, p: QaRetroPolicy['retro']['kpi']): string[] {
  const out: string[] = [];
  if (k.questionsPerLand !== null && k.questionsPerLand > p.questionsPerLandMax) out.push(`질문/착지 ${k.questionsPerLand} > ${p.questionsPerLandMax}`);
  if (k.waitP50 !== null && k.waitP50 > p.answerWaitP50MaxMin) out.push(`답 지연 p50 ${k.waitP50}분 > ${p.answerWaitP50MaxMin}분`);
  if (k.noAnswerShare !== null && k.noAnswerShare > p.unansweredShareMax) out.push(`미답(무답 종결 포함) ${pct(k.noAnswerShare, 1)} > ${pct(p.unansweredShareMax, 1)}`);
  return out;
}

/** Promotion: same shape ≥ promote_min · answered · one answer ≥ same_answer_share_min · that answer is not already a table/machine. */
export function promotionsOf(pats: readonly QaPattern[], r: QaRetroPolicy['retro']): Promotion[] {
  return pats.filter(x => r.promoteSources.includes(x.source) && !x.cause.split(':').slice(1).some(c => r.neverPromoteCodes.includes(c)) && x.count >= r.promoteMin && x.topAnswer && x.topAnswer.subject !== 'auto' && x.topAnswer.share >= r.sameAnswerShareMin)
    .slice(0, r.promoteMax).map(x => {
      const target = r.promoteTargets[x.source] ?? r.promoteTargets.mail ?? '(정책 promote_targets)';
      const answerers = top(x.answerers, 4);
      return {
        cause: x.cause, count: x.count, answer: x.topAnswer!.key, share: x.topAnswer!.share, answerers, target,
        line: `\`${x.cause}\` ${x.count}회 · 답 «${x.topAnswer!.key}» ${pct(x.topAnswer!.share, 1)} (${answerers}) → ${target} 에 고정 답 한 줄 (COS 가 답한다) · 근거 ${x.ids.join(' ')}`,
      };
    });
}

const cellIdOf = (cause: string): string => {
  let h = 0; for (const ch of cause) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const stem = cause.replace(/[^A-Za-z0-9]+/gu, '-').replace(/^-|-$/gu, '').toUpperCase().slice(0, 28);
  return `QA-UP-${stem}-${h.toString(16).slice(0, 6).toUpperCase()}`;
};

// A question addressed to an R&R actor identifies its domain only when all matching domains agree on A.
// Ambiguous or unmapped mail retains the existing source fallback rather than inventing a domain.
function mailAccountable(pattern: QaPattern): string | null {
  const map = loadLiaisonMap();
  if (!map || pattern.recipients.length !== 1) return null;
  const recipient = pattern.recipients[0]![0];
  const owners = new Set([...map.rnr.domains.values()].filter(d => d.A.length === 1 && d.A[0] === recipient).map(d => d.A[0]!));
  return owners.size === 1 ? [...owners][0]! : null;
}

/** Upstream: a shape ≥ upstream_min — one cell proposal each (top N, owned by that shape's R&R A). */
export function upstreamOf(pats: readonly QaPattern[], r: QaRetroPolicy['retro']): UpstreamCell[] {
  return pats.filter(x => x.count >= r.upstreamMin)
    .slice(0, r.upstreamMax).map(x => {
      const id = cellIdOf(x.cause);
      const noAns = x.unanswered + x.closedWithout;
      return {
        id, cause: x.cause, count: x.count, owner: (x.source === 'mail' ? mailAccountable(x) : null) ?? r.upstreamOwner[x.source] ?? r.upstreamOwner.default ?? 'OP',
        title: `[질문 상류] ${x.cause} ${x.count}회 · 답 없이 끝남 ${noAns} — 이 질문이 안 생기는 문·정책·주인`,
        body: `qa-retro: ${r.windowH}h 창 같은 꼴 ${x.cause} ${x.count}회 · 답 없이 끝남 ${noAns}(${pct(noAns, x.count)}) · 묻는 쪽 ${top(x.askers)} · 받는 쪽 ${top(x.recipients)} · 근거 ${x.ids.join(' ')}. 답을 더 빨리 쓰는 것이 아니라 이 질문이 생기지 않게(구조 필드·답 표·주인) 고친다.`,
        doneProof: { universe: 'ops-synthetic', command: `eln qa ledger --since ${r.windowH}h --cause '${x.cause}' --count` },
      };
    });
}

/** L5 — what each top shape is worth (deterministic sentence · the LLM may rewrite the words, never the numbers). */
export function leverageOf(pats: readonly QaPattern[], total: number, n: number): string[] {
  return pats.slice(0, n).map(x => `\`${x.cause}\` 이 사라지면 ${x.count}건(${pct(x.count, total)}) 이 사라진다 · 막힌 쪽 ${top(x.askers)} · 답 쓰는 쪽 ${top(x.answerers)}${x.unanswered + x.closedWithout ? ` · 답 없이 끝남 ${x.unanswered + x.closedWithout}` : ''}`);
}

/** L6 — structural signals → hypothesis lines (which door · policy · owner is missing). */
export function hypothesesOf(pats: readonly QaPattern[], r: QaRetroPolicy['retro'], hq: string, n: number): string[] {
  const out: string[] = [];
  for (const x of pats.slice(0, n)) {
    const why: string[] = [];
    if (x.cause.endsWith(':-')) why.push('문이 구조 필드를 받지 않는다(꼴 코드 끝이 «-» — about/reason/cls 없음) → 답 표가 못 맞춘다');
    if ((x.unanswered + x.closedWithout) / x.count >= r.upstreamUnansweredShareMin) why.push(`주인이 없다 — ${pct(x.unanswered + x.closedWithout, x.count)} 가 답 없이 끝남 (받는 쪽 ${top(x.recipients, 2)})`);
    if (r.promoteSources.includes(x.source) && x.topAnswer && x.topAnswer.subject !== 'auto' && x.topAnswer.share >= r.sameAnswerShareMin && x.count >= r.promoteMin) why.push(`답이 정해져 있는데 표가 없다 — 같은 답(${x.topAnswer.key}) ${pct(x.topAnswer.share, 1)} 를 사람 자리가 손으로 씀`);
    if (!r.promoteSources.includes(x.source) && x.count >= r.promoteMin && x.cells < x.count / 2) why.push(`질문이 구조 필드를 달지 않는다 — 칸 ref ${x.cells}/${x.count} · 답도 자유 문장(표로 못 받는다)`);
    const direct = x.recipients.find(([to]) => to === hq)?.[1] ?? 0;
    if (direct / x.count >= 0.3 && x.askers.some(([a]) => a !== hq)) why.push(`문이 조율자를 건너뛴다 — ${hq} 직행 ${direct}건`);
    if (x.answerers.length >= 3 && x.answered >= r.promoteMin) why.push(`같은 판정을 ${x.answerers.length}곳이 따로 쓴다(${top(x.answerers, 4)})`);
    out.push(`\`${x.cause}\`: ${why.length ? why.join(' · ') : '구조 신호 없음 — 표본을 읽어 다음 회고에서 가설'}`);
  }
  return out;
}

/** The five «OP 체계 회의 입력» lines — signals/questions first; org/KPI items go to the daily agenda (agendaOf). */
export function meetingOf(input: { kpi: QaKpi; breaches: readonly string[]; pats: readonly QaPattern[]; promotions: readonly Promotion[]; upstream: readonly UpstreamCell[]; hq: string; cos: readonly string[] }): string[] {
  const { kpi, pats, hq } = input;
  const dup = pats.filter(x => x.answerers.length >= 3 && x.answered >= 3).slice(0, 2);
  const direct = pats.reduce((s, x) => s + (x.recipients.find(([to]) => to === hq)?.[1] ?? 0), 0);
  const noOwner = pats.filter(x => x.recipients.length === 1 && x.unanswered === x.count && x.count >= 3).reduce((s, x) => s + x.count, 0);
  const repeat = input.promotions.reduce((s, p) => s + p.count, 0);
  const clock = pats.reduce((s, x) => s + x.closedWithout, 0);
  const cosAns = pats.reduce((s, x) => s + x.answerers.filter(([by]) => input.cos.includes(by)).reduce((a, [, v]) => a + v, 0), 0);
  const seatAns = pats.reduce((s, x) => s + x.answerers.filter(([by]) => !input.cos.includes(by)).reduce((a, [, v]) => a + v, 0), 0);
  return [
    `① KPI — 질문 ${kpi.questions} · ✋ 질문 ${kpi.handQuestions ?? '모름'} · 질문/착지 ${kpi.questionsPerLand ?? '모름'} · 답 p50 ${kpi.waitP50 ?? '—'}분 · 미답 ${kpi.unansweredShare === null ? '—' : pct(kpi.unansweredShare, 1)}(무답 종결 포함 ${kpi.noAnswerShare === null ? '—' : pct(kpi.noAnswerShare, 1)}) · 승격 ${kpi.promotedRules}${input.breaches.length ? ` · 기준 밖: ${input.breaches.join(' · ')}` : ''}`,
    `② 새 루프 에이전트 — ${input.upstream.length ? `주인 없는 꼴 ${input.upstream.length}(${input.upstream.map(u => u.cause).join(' · ')}) → 기존 에이전트 확장 우선 · 상류 칸 제안` : '필요 없음(주인 없는 반복 꼴 0)'}`,
    `③ 중복 — ${dup.length ? dup.map(x => `\`${x.cause}\` 답을 ${x.answerers.length}곳이 따로 씀(${top(x.answerers, 4)})`).join(' · ') : '같은 꼴을 여러 곳이 답한 것 없음'}`,
    `④ 조직 노이즈 — ${hq} 직행 질문 ${direct} · 반복 질문(승격 후보) ${repeat} · 받는 이 없음 ${noOwner} · 답 없이 시계·닫힘으로 끝남 ${clock} · 답 주체 COS ${cosAns} 대 자리 ${seatAns}`,
    `⑤ 조직 변경 제안 — ${input.promotions.length ? input.promotions.map(p => `\`${p.cause}\` 1차 답 주인 ${p.answerers.split(' ')[0]} → COS(표)`).join(' · ') : '없음'}${input.upstream.length ? ` · 상류 칸 주인 ${[...new Set(input.upstream.map(u => u.owner))].join(',')}` : ''} (자리·권한 변경은 하루 회고 안건)`,
  ];
}

/** Org/KPI items the 4h retro stacks for the daily (대표 09:5x «쌓기만»). */
export function agendaOf(slot: string, at: string, breaches: readonly string[], promotions: readonly Promotion[], upstream: readonly UpstreamCell[]): AgendaItem[] {
  return [
    ...breaches.map(b => ({ at, retro: slot, kind: 'kpi' as const, text: `KPI 기준 밖 — ${b} (목표값 조정 또는 상류 수리)`, refs: [] })),
    ...promotions.map(p => ({ at, retro: slot, kind: 'org' as const, text: `${p.cause} 1차 답 주인 이관(${p.answerers} → COS 표)`, refs: [p.cause] })),
    ...upstream.map(u => ({ at, retro: slot, kind: 'org' as const, text: `주인 없는 꼴 ${u.cause} ${u.count}회 — 주인 지정(${u.owner} 제안 · 칸 ${u.id})`, refs: [u.id] })),
  ];
}

/** Local YYYYMMDD-HH of the slot that ends at `until` (the retro file name). */
export function slotName(until: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${until.getFullYear()}${p(until.getMonth() + 1)}${p(until.getDate())}-${p(until.getHours())}`;
}

/** The slot boundary at or before `now`: local hours ≡ daily_hour (mod window_h) — 4h ⊕ 21 → 01·05·09·13·17·21. */
export function slotEnd(now: Date, windowH: number, dailyHour: number): Date {
  const d = new Date(now.getTime()); d.setMinutes(0, 0, 0);
  const back = (((d.getHours() - dailyHour) % windowH) + windowH) % windowH;
  d.setHours(d.getHours() - back);
  return d;
}

export function buildRetro(input: { ledger: QaLedger; lands: number | null; promotedRules: number; policy: QaRetroPolicy; slot: string; hq: string; now: Date }): QaRetro {
  const r = input.policy.retro;
  const pats = patternsOf(input.ledger.rows);
  const kpi = kpiOf(input.ledger, input.lands, input.promotedRules);
  const breaches = kpiBreachesOf(kpi, r.kpi);
  const promotions = promotionsOf(pats, r);
  const upstream = upstreamOf(pats, r);
  const hours = Math.round((Date.parse(input.ledger.until) - Date.parse(input.ledger.since)) / 3_600_000);
  return {
    slot: input.slot, window: { since: input.ledger.since, until: input.ledger.until, hours }, kpi, kpiBreaches: breaches,
    patterns: pats.slice(0, r.topPatterns), leverage: leverageOf(pats, kpi.questions, r.topPatterns), hypotheses: hypothesesOf(pats, r, input.hq, r.topPatterns),
    promotions, upstream,
    meeting: meetingOf({ kpi, breaches, pats, promotions, upstream, hq: input.hq, cos: input.policy.ledger.cos }),
    agenda: agendaOf(input.slot, input.now.toISOString(), breaches, promotions, upstream),
    sources: input.ledger.sources,
  };
}

/** The COS ② card to OP — «질문 N · 상위 꼴 3 · 제안 K» ⊕ the five meeting lines. */
export function cardOf(rt: QaRetro, file: string): string {
  const top3 = rt.patterns.slice(0, 3).map(p => `${p.cause} ${p.count}`).join(' · ');
  return [`[COS · 질문 회고 ${rt.slot}] 질문 ${rt.kpi.questions} · 상위 꼴 3: ${top3 || '—'} · 제안 ${rt.promotions.length + rt.upstream.length}(승격 ${rt.promotions.length} · 상류 칸 ${rt.upstream.length}) · ${file}`, ...rt.meeting].join('\n');
}

/** The retro page (SCQA). `prose` = optional LLM rewrites of the L5 / L6 sentences (same count · numbers unchanged). */
export function renderRetro(rt: QaRetro, prose: { leverage?: readonly string[]; hypotheses?: readonly string[]; model?: string } = {}): string {
  const k = rt.kpi;
  const src = rt.sources.map(s => `${s.source} ${s.rows}${s.error ? `(오류: ${s.error.slice(0, 60)})` : ''}`).join(' · ');
  const lev = prose.leverage?.length === rt.leverage.length ? prose.leverage : rt.leverage;
  const hyp = prose.hypotheses?.length === rt.hypotheses.length ? prose.hypotheses : rt.hypotheses;
  const lines = [
    `# 질문·답 회고 ${rt.slot}`,
    '',
    `- 창: ${rt.window.since} → ${rt.window.until} (${rt.window.hours}h) · 작성: COS(qa-retro 그래프 몸) · 문장: ${prose.model ?? '템플릿'}`,
    `- 원장(기존 원장의 보기): ${src}`,
    '',
    '## S — 상황',
    `질문 ${k.questions} · ✋ 질문 ${k.handQuestions ?? '모름'} · 착지 ${k.lands ?? '모름'} · 질문/착지 ${k.questionsPerLand ?? '모름'} · 답 p50 ${k.waitP50 ?? '—'}분 · 미답 ${k.unansweredShare === null ? '—' : pct(k.unansweredShare, 1)} · 무답 종결 포함 ${k.noAnswerShare === null ? '—' : pct(k.noAnswerShare, 1)} · 승격된 규칙 ${k.promotedRules}`,
    '',
    '## C — 문제',
    rt.kpiBreaches.length ? `기준 밖: ${rt.kpiBreaches.join(' · ')}.` : 'KPI 는 기준 안 — 반복 꼴만 본다.',
    '',
    '## Q — 질문',
    '어느 꼴을 없애면 질문 대부분이 사라지나? 그 꼴은 어느 문·정책·주인이 없어서 생기나?',
    '',
    '## A — 답',
    '',
    '### L4 반복 꼴',
    '| # | 꼴 | 건 | 답(주체/방식) | 미답 · 무답종결 | p50 | 묻는 쪽 | 근거 |',
    '|---|---|---|---|---|---|---|---|',
    ...rt.patterns.map((p, i) => `| ${i + 1} | \`${p.cause}\` | ${p.count} | ${p.topAnswer ? `${p.topAnswer.key} ${pct(p.topAnswer.share, 1)}` : '—'} | ${p.unanswered} · ${p.closedWithout} | ${p.waitP50 ?? '—'} | ${top(p.askers, 2)} | ${p.ids.join(' ')} |`),
    '',
    '### L5 최대 지렛대',
    ...lev.map(l => `- ${l}`),
    '',
    '### L6 구조 가설',
    ...hyp.map(l => `- ${l}`),
    '',
    '### 행동',
    `**고정 답 규칙 승격 제안 ${rt.promotions.length}**`,
    ...(rt.promotions.length ? rt.promotions.map(p => `- ${p.line}`) : ['- 없음']),
    `**상류 칸 제안 ${rt.upstream.length} → BRD**`,
    ...(rt.upstream.length ? rt.upstream.map(u => `- ${u.id} (주인 ${u.owner}) — ${u.title} · doneProof ${u.doneProof.universe}: \`${u.doneProof.command}\``) : ['- 없음']),
    '',
    '## OP 체계 회의 입력 (신호·질문 위주)',
    ...rt.meeting,
    '',
    '### 하루 회고 안건 (조직·KPI — 쌓기만)',
    ...(rt.agenda.length ? rt.agenda.map((a, i) => `${i + 1}. [${a.kind}] ${a.text}`) : ['- 없음']),
    '',
  ];
  return lines.join('\n');
}

// ── daily (21:00 · 조직·KPI) ───────────────────────────────────────────────────────────────────────────────────────

export interface DailyInput {
  readonly date: string;                  // YYYYMMDD
  readonly retros: ReadonlyArray<{ readonly slot: string; readonly file: string; readonly meeting: readonly string[] }>;
  readonly agenda: readonly AgendaItem[];
  readonly kpi24: QaKpi;
  readonly breaches24: readonly string[];
  readonly patterns24: readonly QaPattern[];
}

export function renderDaily(d: DailyInput): string {
  const kinds = tally(d.agenda.map(a => a.text));
  return [
    `# 조직·KPI 하루 회고 ${d.date}`,
    '',
    `- 입력: 그날 4시간 회고 ${d.retros.length}장(${d.retros.map(r => r.slot.slice(-2)).join(' · ') || '없음'}) ⊕ 안건 ${d.agenda.length} ⊕ KPI 원장 24h`,
    '',
    '## S — 24h KPI',
    `질문 ${d.kpi24.questions} · ✋ 질문 ${d.kpi24.handQuestions ?? '모름'} · 착지 ${d.kpi24.lands ?? '모름'} · 질문/착지 ${d.kpi24.questionsPerLand ?? '모름'} · 답 p50 ${d.kpi24.waitP50 ?? '—'}분 · 미답 ${d.kpi24.unansweredShare === null ? '—' : pct(d.kpi24.unansweredShare, 1)} · 무답 종결 포함 ${d.kpi24.noAnswerShare === null ? '—' : pct(d.kpi24.noAnswerShare, 1)} · 승격된 규칙 ${d.kpi24.promotedRules}`,
    d.breaches24.length ? `기준 밖: ${d.breaches24.join(' · ')}` : 'KPI 기준 안',
    '',
    '## C — 하루 반복 꼴 상위',
    ...d.patterns24.slice(0, 5).map((p, i) => `${i + 1}. \`${p.cause}\` ${p.count} · 답 ${p.topAnswer?.key ?? '—'} · 답 없이 끝남 ${p.unanswered + p.closedWithout}`),
    '',
    '## Q — 오늘 OP 가 정할 조직·KPI',
    '',
    '## A — 안건 (4시간 회고가 쌓은 것 · 같은 안건은 한 줄 · 횟수)',
    ...(kinds.length ? kinds.map(([t, n], i) => `${i + 1}. ${t}${n > 1 ? ` (×${n})` : ''}`) : ['- 없음']),
    '',
    '### 4시간 회고의 «체계 회의 입력»',
    ...d.retros.flatMap(r => [`- ${r.slot} (${r.file})`, ...r.meeting.map(m => `  - ${m}`)]),
    '',
  ].join('\n');
}

export function dailyCardOf(d: DailyInput, file: string): string {
  const uniq = new Set(d.agenda.map(a => a.text)).size;
  return [`[COS · 조직·KPI 하루 회고 ${d.date}] 4시간 회고 ${d.retros.length}장 · 안건 ${uniq} · 질문/착지 ${d.kpi24.questionsPerLand ?? '모름'} · 기준 밖 ${d.breaches24.length} · ${file}`,
    ...[...new Set(d.agenda.map(a => a.text))].slice(0, 5).map((t, i) => `${i + 1}. ${t}`)].join('\n');
}
