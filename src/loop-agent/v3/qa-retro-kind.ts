// LOOP-AGENT v3 executor kind `qa-retro.observe` — QA-LEDGER-3H-RETRO (대표 11-30 09:3x «질문이 생기는 것은 체계 전체의 중요 신호 ·
// 질문과 답을 차곡차곡 모아 … Bloom 4·5 단계 회고» · 09:4x «OP 체계 회의 입력» · 09:5x «21:00 하루 회고» · 10:0x «4시간»).
// A whole body as ONE shared kind (no per-agent TS): graphs/triggers/qa-retro.yaml runs it, owned by loop:steward-mail (COS — the
// seat that sees the most questions · its agent.yaml supervises: qa-retro · KPI questions_per_land).
//
// 오컴: the supervisor auditor audits AGENTS (watch-only · tick age); this retro reads QUESTIONS across the federation — different
//   subject, no overlap. The judge butler · land graph · COS keep answering; this body only counts their questions by shape and
//   proposes (rule line · upstream cell) — it never answers a question itself.
//
// observe = the slot boundary (local hours ≡ daily_hour mod window_h) → the slot's retro file absent → `retro` due; the daily
//   hour and its daily file absent → `daily` due. KPI = questions per land over the last window (null when unmeasured).
// retro   = kit/qa-ledger (the VIEW over ✋ · blocks · mail · judge · land ledgers) → retro.ts → the page
//   <seat-state>/<retro_dir>/<YYYYMMDD-HH>.md ⊕ agenda rows (조직·KPI · for the daily) ⊕ promotions.jsonl ⊕ the COS card to OP ⊕
//   one upstream-cell proposal mail per owner-less shape to BRD (only drafts that pass the cell door · principles-lint cell-door).
// daily   = the day's 4h retros ⊕ agenda ⊕ the 24h KPI → <YYYYMMDD>-daily.md ⊕ one card to OP.
// 세 얼굴: 관측 = the pages ⊕ last-tick.json / 판단 근거 = graphs/policies/qa-retro.yaml (numbers) ⊕ the source rows' structured fields /
//   수복과 인계 = a source that fails is named on the page (출처 line) · a breach lasting escalate_after_min = the runtime's KPI card.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BodyEnv } from '../registry.js';
import type { ActionResult, AgentBody, Observation, PlannedAction, Subject } from '../runtime.js';
import type { QaLedger } from '../../kit/qa-ledger/ledger.js';
import type { QaRetroPolicy } from '../../kit/qa-ledger/policy.js';
import {
  type AgendaItem, type QaRetro, type UpstreamCell, buildRetro, cardOf, dailyCardOf, kpiBreachesOf, kpiOf, patternsOf, promotionsOf, renderDaily, renderRetro, slotEnd, slotName,
} from '../../kit/qa-ledger/retro.js';
import {
  type ApplyRow, type BlockTable, type TableRule, activePromotions, decideApply, decisionItems, decisionMailOf, effectLines, overdueRefs, overlayRules, renderApply, signalMailOf,
} from '../../kit/qa-ledger/apply.js';

export const QA_RETRO_KIND = 'qa-retro.observe';

export interface QaRetroDeps {
  policy(): QaRetroPolicy;
  /** the seat-state root (the retro dir is under it) */
  seatState(): string;
  ledger(sinceMs: number, untilMs: number): QaLedger;
  lands(sinceMs: number, untilMs: number): number | null;
  /** mail (deduped by key) — the mail id, null = already sent, false = failed */
  post(key: string, to: string, body: string, kind: string): number | string | null | false;
  /** the cell door (principles-lint cell-door) — refusal lines; [] = it would pass */
  lintCell(cell: { id: string; owner: string; doneProof: { universe: string; command: string } }, now: Date): string[];
  /** optional LLM rewrite of the L5 · L6 sentences (numbers guarded) — null = template */
  prose(rt: QaRetro, now: Date): Promise<{ leverage?: string[]; hypotheses?: string[]; model?: string } | null>;
  // ── QA-RETRO-APPLY doors ──
  /** the steward's block table in force (built-in ⊕ override) */
  blockTable(): BlockTable;
  /** write the whole promoted rule set to the steward override (`blockAnswerPromoted.rules`) — null = written · else why not */
  writePromoted(rules: readonly TableRule[]): string | null;
  /** the active board has this cell id (null = the board could not be read) */
  cellExists(id: string): boolean | null;
  /** register an upstream cell on the active board (the addItem path · origin generator qa-retro) → the version · throws why */
  addCell(cell: UpstreamCell, priority: string): string;
  /** refs of OP's seat-recorded decisions since (decision ledger) */
  opDecided(sinceMs: number): ReadonlySet<string>;
}

const readJsonl = <T>(file: string): T[] => {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
};
const localDate = (d: Date): string => slotName(d).slice(0, 8);

/** (Before QA-RETRO-APPLY) promoted = a cause proposed earlier whose answers are now the table's (top answer subject auto/COS).
 *  The KPI now counts promote rows in the apply ledger ({@link promotedIn}). */
export function promotedCount(proposed: ReadonlyArray<{ cause: string }>, ledger: QaLedger, cos: readonly string[]): number {
  const pats = patternsOf(ledger.rows);
  const now = new Map(pats.map(p => [p.cause, p]));
  let n = 0;
  for (const c of new Set(proposed.map(p => p.cause))) {
    const p = now.get(c);
    if (p && p.topAnswer && (p.topAnswer.subject === 'auto' || cos.includes(p.topAnswer.subject))) n++;
  }
  return n;
}

/** promote rows of the apply ledger in [sinceMs, untilMs] — the KPI «승격된 규칙». */
export const promotedIn = (rows: readonly ApplyRow[], sinceMs: number, untilMs: number): number =>
  rows.filter(r => r.op === 'promote' && Date.parse(r.at) >= sinceMs && Date.parse(r.at) <= untilMs).length;

export function createQaRetroBody(env: BodyEnv, deps: QaRetroDeps = liveQaRetroDeps(env)): AgentBody {
  let due: { retro: Date | null; daily: Date | null } = { retro: null, daily: null };
  let policy: QaRetroPolicy | null = null;
  const dir = (): string => join(deps.seatState(), policy!.retro.retroDir);
  const ledgerFile = (): string => join(dir(), policy!.apply.ledgerFile);
  const appendRow = (row: ApplyRow): void => appendFileSync(ledgerFile(), `${JSON.stringify(row)}\n`);

  const observe = (ctx: { now: Date }): Observation => {
    policy = deps.policy();
    const r = policy.retro;
    const end = slotEnd(ctx.now, r.windowH, r.dailyHour);
    const retroFile = join(dir(), `${slotName(end)}.md`);
    const dailyFile = join(dir(), `${localDate(end)}-daily.md`);
    due = {
      retro: existsSync(retroFile) ? null : end,
      daily: end.getHours() === r.dailyHour && !existsSync(dailyFile) ? end : null,
    };
    let kpi: number | null = null; let facts: string[] = [];
    try {
      const since = end.getTime() - r.windowH * 3_600_000;
      const l = deps.ledger(since, end.getTime()); const lands = deps.lands(since, end.getTime());
      const k = kpiOf(l, lands, 0);
      kpi = k.questionsPerLand;
      facts = [`지난 ${r.windowH}h 질문 ${k.questions} · ✋ 질문 ${k.handQuestions ?? '모름'} · 착지 ${lands ?? '모름'} · 질문/착지 ${k.questionsPerLand ?? '모름'} · 출처 ${l.sources.map(s => `${s.source} ${s.rows}${s.error ? '!' : ''}`).join(' ')}`];
    } catch (e) { facts = [`원장 읽기 실패 → 모름 (${(e instanceof Error ? e.message : String(e)).slice(0, 100)})`]; }
    const subjects: Subject[] = [
      ...(due.retro ? [{ id: slotName(due.retro), kind: 'retro-due', summary: `${slotName(due.retro)} 회고 없음 — ${r.windowH}h 창 차례` }] : []),
      ...(due.daily ? [{ id: `${localDate(due.daily)}-daily`, kind: 'daily-due', summary: `${localDate(due.daily)} 하루 회고 없음 — ${r.dailyHour}:00 차례` }] : []),
    ];
    return { kpi, subjects, facts };
  };

  const plan: AgentBody['plan'] = (obs): PlannedAction[] => [
    ...obs.subjects.filter(s => s.kind === 'retro-due').map(s => ({ action: 'retro', target: s.id, why: s.summary })),
    ...obs.subjects.filter(s => s.kind === 'daily-due').map(s => ({ action: 'daily', target: s.id, why: s.summary })),
  ];

  const actions: AgentBody['actions'] = {
    retro: {
      describe: '지난 창(정책 window_h)의 질문·답 원장 → L4 반복 꼴 · L5 지렛대 · L6 가설 · 승격 제안 · 상류 칸 제안 → 회고 한 장(<retro_dir>/<YYYYMMDD-HH>.md) ⊕ 하루 회고 안건 ⊕ OP 에 COS 카드 1 ⊕ 적용(QA-RETRO-APPLY): 기계적 조건의 고정 답 자동 승격(원장 → 행정관 덮어쓰기) · 칸 문 통과 상류 칸 등록(BRD 알림) · 지연 안건 OP KPI 신호 · 문장만 LLM(시간당 상한)',
      async run(target, ctx): Promise<ActionResult> {
        if (!policy || !due.retro || slotName(due.retro) !== target) return { ok: false, line: `${target}: 방금 관측에 이 회고 차례가 없다` };
        const r = policy.retro; const end = due.retro;
        const since = end.getTime() - r.windowH * 3_600_000;
        const ledger = deps.ledger(since, end.getTime());
        mkdirSync(dir(), { recursive: true });
        const promoFile = join(dir(), 'promotions.jsonl');
        // QA-RETRO-APPLY ① — auto promotion (mechanical conditions only) → the apply ledger → the steward override (re-derived every retro)
        const before = readJsonl<ApplyRow>(ledgerFile());
        const effects = effectLines(before, ledger.rows, target);
        let table: BlockTable = { rules: [], answers: [] }; let tableErr: string | null = null;
        try { table = deps.blockTable(); } catch (e) { tableErr = `표 읽기 실패 — ${e instanceof Error ? e.message : String(e)}`; }
        const dec = tableErr ? { promote: [], skipped: [] } : decideApply({ proposals: promotionsOf(patternsOf(ledger.rows), r), rows: ledger.rows, ledger: before, table, policy, slot: target, now: ctx.now });
        for (const p of dec.promote) appendRow(p);
        const applyRows = [...before, ...dec.promote];
        const overlay = tableErr ?? deps.writePromoted(overlayRules(applyRows));
        const rt = buildRetro({ ledger, lands: deps.lands(since, end.getTime()), promotedRules: promotedIn(applyRows, since, ctx.now.getTime()), policy, slot: target, hq: r.cardTo, now: ctx.now });
        const prose = await deps.prose(rt, ctx.now).catch(() => null);
        const file = join(dir(), `${target}.md`);
        // QA-RETRO-APPLY ② — upstream cells: the cell door ⊕ not on the board → registered (BRD hears one line · orders it)
        const cells: Array<Extract<ApplyRow, { op: 'cell' }>> = [];
        for (const u of rt.upstream) {
          const why = deps.lintCell({ id: u.id, owner: u.owner, doneProof: u.doneProof }, ctx.now);
          const base = { op: 'cell' as const, at: ctx.now.toISOString(), slot: target, id: u.id, cause: u.cause, owner: u.owner };
          let row: Extract<ApplyRow, { op: 'cell' }>;
          if (why.length) row = { ...base, result: 'refused', why: why[0]!.slice(0, 160) };
          else {
            const has = deps.cellExists(u.id);
            if (has === null) row = { ...base, result: 'failed', why: '판을 못 읽음' };
            else if (has) row = { ...base, result: 'exists' };
            else { try { row = { ...base, result: 'added', version: deps.addCell(u, policy.apply.cellPriority) }; } catch (e) { row = { ...base, result: 'failed', why: (e instanceof Error ? e.message : String(e)).slice(0, 160) }; } }
          }
          if (!before.some(b => b.op === 'cell' && b.id === u.id && b.result === row.result)) appendRow(row);
          cells.push(row);
        }
        // QA-RETRO-APPLY ③ — agenda delivered to OP and still undecided past overdue_windows → one OP KPI signal (new refs only)
        const overdueH = r.windowH * policy.apply.overdueWindows;
        let overdue: string[] = [];
        try { overdue = overdueRefs(applyRows, deps.opDecided(ctx.now.getTime() - 7 * 86_400_000), ctx.now.getTime(), overdueH * 3_600_000); } catch { overdue = []; }
        if (overdue.length) {
          const to = policy.apply.opKpiSignalTo;
          const mail = deps.post(`qa-retro:op-overdue:${target}`, to, signalMailOf(target, overdue, overdueH), 'report');
          appendRow({ op: 'signal', at: ctx.now.toISOString(), slot: target, to, refs: overdue, mail });
        }
        const applyText = renderApply({ effects, applied: dec.promote, skipped: dec.skipped, cells, overlay, overdue, active: activePromotions(applyRows).length });
        writeFileSync(file, `${renderRetro(rt, prose ?? {})}\n${applyText}`);
        for (const a of rt.agenda) appendFileSync(join(dir(), r.agendaFile), `${JSON.stringify(a)}\n`);
        for (const p of rt.promotions) appendFileSync(promoFile, `${JSON.stringify({ at: ctx.now.toISOString(), slot: target, cause: p.cause, target: p.target, count: p.count })}\n`);
        const card = deps.post(`qa-retro:card:${target}`, r.cardTo, cardOf(rt, file), 'report');
        const sent: string[] = []; const refused: string[] = [];
        for (const c of cells) {
          if (c.result === 'refused' || c.result === 'failed') { refused.push(`${c.id}: ${c.why ?? c.result}`); continue; }
          const u = rt.upstream.find(x => x.id === c.id)!;
          const body = [`[COS · 상류 칸 ${c.result === 'added' ? `등록 · 판 ${c.version}` : '이미 판에 있음'} · qa-retro ${target}] ${u.title}`, u.body,
            `주인 ${u.owner} · 순번·범위는 BRD(공급 A) · 다른 주인이 맞으면 eln release checklist set ${u.id} --owner <자리>`, `회고: ${file}`].join('\n');
          const id = deps.post(`qa-retro:upstream:${u.id}`, r.upstreamTo, body, 'info');
          if (id !== false) sent.push(u.id);
        }
        return {
          ok: true,
          line: `${target} 회고 · 질문 ${rt.kpi.questions} · 상위 꼴 ${rt.patterns.slice(0, 3).map(p => `${p.cause}×${p.count}`).join(' ') || '—'} · 승격 제안 ${rt.promotions.length} · 자동 승격 ${dec.promote.length}${overlay ? `(덮어쓰기 실패 ${overlay.slice(0, 80)})` : ''} · 상류 ${sent.length}${refused.length ? ` (거절 ${refused.join(' · ')})` : ''}${overdue.length ? ` · OP 지연 신호 ${overdue.length}` : ''} · 카드 ${card === false ? '실패' : card === null ? '이미' : `#${card}`} · 문장 ${prose?.model ?? '템플릿'}`,
          ref: file, undo: `자동 승격 = eln qa revoke <꼴> <이유> (원장 ${policy.apply.ledgerFile} 해제 행 → 덮어쓰기에서 빠짐) · 상류 칸 = BRD 가 eln release checklist set <칸> · 회고 페이지는 덧쓰기 없음`,
        };
      },
    },
    daily: {
      describe: '그날 4시간 회고 ⊕ 쌓인 조직·KPI 안건 ⊕ KPI 원장 24h → 하루 회고 한 장(<retro_dir>/<YYYYMMDD>-daily.md) ⊕ OP 카드 1',
      run(target, ctx): ActionResult {
        if (!policy || !due.daily) return { ok: false, line: `${target}: 방금 관측에 하루 회고 차례가 없다` };
        const r = policy.retro; const end = due.daily; const date = localDate(end);
        const since = end.getTime() - 86_400_000;
        mkdirSync(dir(), { recursive: true });
        const retros = readdirSync(dir()).filter(f => f.startsWith(`${date}-`) && /^\d{8}-\d{2}\.md$/u.test(f)).sort().map(f => {
          const text = readFileSync(join(dir(), f), 'utf8');
          const meeting = text.split('\n').filter(l => /^[①②③④⑤] /u.test(l));
          return { slot: f.slice(0, -3), file: join(dir(), f), meeting };
        });
        const agenda = readJsonl<AgendaItem>(join(dir(), r.agendaFile)).filter(a => Date.parse(a.at) >= since && Date.parse(a.at) <= ctx.now.getTime());
        const ledger = deps.ledger(since, end.getTime());
        const applyRows = readJsonl<ApplyRow>(ledgerFile());
        const kpi24 = kpiOf(ledger, deps.lands(since, end.getTime()), promotedIn(applyRows, since, ctx.now.getTime()));
        const d = { date, retros, agenda, kpi24, breaches24: kpiBreachesOf(kpi24, r.kpi), patterns24: patternsOf(ledger.rows) };
        const file = join(dir(), `${date}-daily.md`);
        writeFileSync(file, renderDaily(d));
        // QA-RETRO-APPLY ④ — the agenda goes to OP's decision queue (kind decision · wake-now) · undecided items only · one mail a day
        let decided: ReadonlySet<string> = new Set();
        try { decided = deps.opDecided(since - 7 * 86_400_000); } catch { decided = new Set(); }
        const items = decisionItems(agenda, date, decided);
        const overdueH = r.windowH * policy.apply.overdueWindows;
        const body = items.length ? `${dailyCardOf(d, file)}\n${decisionMailOf(date, file, items, overdueH)}` : dailyCardOf(d, file);
        const card = deps.post(`qa-retro:daily:${date}`, r.cardTo, body, items.length ? policy.apply.decisionKind : 'report');
        if (items.length && card !== null) appendRow({ op: 'deliver', at: ctx.now.toISOString(), date, to: r.cardTo, mail: card, items });
        return { ok: true, line: `${date} 하루 회고 · 4시간 회고 ${retros.length}장 · 안건 ${agenda.length} · OP 결정 대기 ${items.length} · 질문/착지 ${kpi24.questionsPerLand ?? '모름'} · 카드 ${card === false ? '실패' : card === null ? '이미' : `#${card}`}`, ref: file, undo: '없음 — 하루 한 장 · 안건 결정은 OP(eln decisions record-seat --seat OP --ref qa-agenda:…)' };
      },
    },
  };
  return { observe, plan, actions };
}

// ── live doors (the existing ones) ───────────────────────────────────────────────────────────────────────────────────
export function liveQaRetroDeps(env: BodyEnv): QaRetroDeps {
  const stateRoot = env.stateRoot;
  let pol: QaRetroPolicy | null = null;
  const llmCalls: number[] = [];
  return {
    policy: () => (pol = (require('../../kit/qa-ledger/policy.js') as typeof import('../../kit/qa-ledger/policy.js')).readQaRetroPolicy()),
    seatState() {
      const { resolveSeatStateRoot } = require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js');
      return resolveSeatStateRoot();
    },
    ledger(sinceMs, untilMs) {
      const live = require('../../kit/qa-ledger/ledger-live.js') as typeof import('../../kit/qa-ledger/ledger-live.js');
      const d = live.openLiveLedgerDepsSync(stateRoot);
      try { return live.liveLedger(pol!, sinceMs, untilMs, d); } finally { d.close(); }
    },
    lands: (sinceMs, untilMs) => (require('../../kit/qa-ledger/ledger-live.js') as typeof import('../../kit/qa-ledger/ledger-live.js')).liveLandCount(pol!, stateRoot, sinceMs, untilMs),
    post: (key, to, body, kind) => (require('../live.js') as typeof import('../live.js')).livePostResult(stateRoot, env.card, env.card.id)(key, to, body, kind),
    lintCell(cell, now) {
      try {
        const pl = require('../../kit/principles-lint/index.js') as typeof import('../../kit/principles-lint/index.js');
        return pl.lintPrinciples('cell-door', { subject: 'cell', id: cell.id, owner: cell.owner, kind: 'code', doneProof: cell.doneProof, origin: { by: 'generator', generator: 'qa-retro', purpose: 'work' } }, pl.loadPrinciplesPolicy(), { now })
          .filter(f => f.level === 'refuse').map(pl.principleFindingLine);
      } catch (e) { return [`칸 문 검사 실패 — ${e instanceof Error ? e.message : String(e)}`]; }
    },
    blockTable() {
      const { readStewardMailPolicy } = require('../../kit/mail-route/steward-mail.js') as typeof import('../../kit/mail-route/steward-mail.js');
      const b = readStewardMailPolicy().blockAnswer;
      return { rules: b.rules.map(x => ({ pattern: x.pattern, when: { ...x.when } as Record<string, string | boolean>, action: x.action })), answers: Object.keys(b.answers) };
    },
    writePromoted: rules => liveWritePromoted(rules),
    cellExists(id) {
      try {
        const { readBoardPointer } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
        const { listChecklist } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
        const version = readBoardPointer();
        return version ? listChecklist(version).items.some(i => i.id === id) : null;
      } catch { return null; }
    },
    addCell(cell, priority) {
      const { readBoardPointer } = require('../../ops-dashboard/current-version.js') as typeof import('../../ops-dashboard/current-version.js');
      const { addItem } = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const version = readBoardPointer();
      if (!version) throw new Error('활성 판 없음');
      const prev = process.env.ELANOUS_TRACK;
      process.env.ELANOUS_TRACK = 'qa-retro';
      try {
        addItem(version, { id: cell.id, title: cell.title, owner: cell.owner, dispatchKind: 'code', priority: priority as 'P0' | 'P1' | 'P2', body: cell.body,
          doneCriterion: `같은 창 길이에서 \`${cell.cause}\` 답 없이 끝남이 절반 미만`, doneProof: { universe: cell.doneProof.universe, command: cell.doneProof.command },
          source: 'qa-retro 상류 칸 (COS · QA-RETRO-APPLY)', origin: { by: 'generator', generator: 'qa-retro', purpose: 'work' } });
      } finally { if (prev === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prev; }
      return version;
    },
    opDecided(sinceMs) {
      const { DecisionLedger } = require('../../decisions/decision-ledger.js') as typeof import('../../decisions/decision-ledger.js');
      return new Set(new DecisionLedger().seatReport({ seat: 'OP', since: new Date(sinceMs).toISOString() }).flatMap(r => r.refs ?? []).filter(x => x.startsWith('qa-agenda:')));
    },
    async prose(rt, now) {
      const p = pol!.retro;
      const hourAgo = now.getTime() - 3_600_000;
      while (llmCalls.length && llmCalls[0]! < hourAgo) llmCalls.shift();
      if (llmCalls.length >= p.llmPerHour) return null;
      const { roleLlm } = require('../role-llm.js') as typeof import('../role-llm.js');
      const llm = roleLlm(p.llmRoute, { site: 'loop-agent:qa-retro', maxTokens: 1200 });
      if (!llm) return null;
      llmCalls.push(now.getTime());
      const { numbersPreserved } = require('../../fed-analyst/prose.js') as typeof import('../../fed-analyst/prose.js');
      const sys = ['너는 COS(OP 비서실장)의 질문 회고 문장가다. 아래 줄은 결정적으로 계산된 L5(지렛대)·L6(구조 가설) 줄이다.',
        '각 줄을 OP 가 3초에 읽을 한국어 한 문장으로 바꿔라. 숫자는 원문에 있는 것만 그대로(새 숫자·합계 금지) · «~다» 체 · 꼴 코드(`…`)는 그대로.',
        '출력은 JSON 한 줄: {"leverage":["…"],"hypotheses":["…"]} — 줄 수는 입력과 같게.'].join('\n');
      const user = `L5:\n${rt.leverage.join('\n')}\nL6:\n${rt.hypotheses.join('\n')}`;
      const r = await llm.complete(sys, user);
      const m = /\{[\s\S]*\}/u.exec(r.text);
      if (!m) return null;
      const j = JSON.parse(m[0]) as { leverage?: unknown; hypotheses?: unknown };
      const keep = (xs: unknown, base: readonly string[]): string[] | undefined => Array.isArray(xs) && xs.length === base.length
        ? xs.map((x, i) => typeof x === 'string' && numbersPreserved(base[i]!, x) ? x : base[i]!) : undefined;
      const leverage = keep(j.leverage, rt.leverage); const hypotheses = keep(j.hypotheses, rt.hypotheses);
      return { ...(leverage ? { leverage } : {}), ...(hypotheses ? { hypotheses } : {}), model: r.model };
    },
  };
}

/** The steward override's promoted rules (`<state>/msg/steward-mail.yaml` · key blockAnswerPromoted) — the whole set, comments of the
 *  rest of the file kept (yaml Document). null = written / unchanged · else why not (a broken override is never touched). */
export function liveWritePromoted(rules: readonly TableRule[]): string | null {
  try {
    const { PROMOTED_RULES_KEY } = require('../../kit/mail-route/steward-mail.js') as typeof import('../../kit/mail-route/steward-mail.js');
    const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
    const { parseDocument, Document } = require('yaml') as typeof import('yaml');
    const file = join(elanousStateRoot(), 'msg', 'steward-mail.yaml');
    const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
    const doc = old ? parseDocument(old) : new Document({});
    if (doc.errors.length) return `덮어쓰기 파일 YAML 오류 — 손대지 않음 (${file})`;
    if (rules.length) doc.set(PROMOTED_RULES_KEY, { rules: rules.map(x => ({ pattern: x.pattern, when: { ...x.when }, action: x.action })) });
    else if (doc.has(PROMOTED_RULES_KEY)) doc.delete(PROMOTED_RULES_KEY);
    else return null;
    const next = doc.toString();
    if (next !== old) { mkdirSync(join(elanousStateRoot(), 'msg'), { recursive: true }); writeFileSync(file, next); }
    return null;
  } catch (e) { return e instanceof Error ? e.message : String(e); }
}
