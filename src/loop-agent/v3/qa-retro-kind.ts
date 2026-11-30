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
  type AgendaItem, type QaRetro, buildRetro, cardOf, dailyCardOf, kpiBreachesOf, kpiOf, patternsOf, renderDaily, renderRetro, slotEnd, slotName,
} from '../../kit/qa-ledger/retro.js';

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
}

const readJsonl = <T>(file: string): T[] => {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { return [JSON.parse(l) as T]; } catch { return []; } });
};
const localDate = (d: Date): string => slotName(d).slice(0, 8);

/** Promoted = a cause proposed earlier whose answers are now the table's (top answer subject auto/COS). */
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

export function createQaRetroBody(env: BodyEnv, deps: QaRetroDeps = liveQaRetroDeps(env)): AgentBody {
  let due: { retro: Date | null; daily: Date | null } = { retro: null, daily: null };
  let policy: QaRetroPolicy | null = null;
  const dir = (): string => join(deps.seatState(), policy!.retro.retroDir);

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
      facts = [`지난 ${r.windowH}h 질문 ${k.questions} · 착지 ${lands ?? '모름'} · 질문/착지 ${k.questionsPerLand ?? '모름'} · 출처 ${l.sources.map(s => `${s.source} ${s.rows}${s.error ? '!' : ''}`).join(' ')}`];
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
      describe: '지난 창(정책 window_h)의 질문·답 원장 → L4 반복 꼴 · L5 지렛대 · L6 가설 · 승격 제안 · 상류 칸 제안 → 회고 한 장(<retro_dir>/<YYYYMMDD-HH>.md) ⊕ 하루 회고 안건 ⊕ OP 에 COS 카드 1 ⊕ BRD 에 상류 칸 제안(칸 문 검사 통과분만) · 문장만 LLM(시간당 상한)',
      async run(target, ctx): Promise<ActionResult> {
        if (!policy || !due.retro || slotName(due.retro) !== target) return { ok: false, line: `${target}: 방금 관측에 이 회고 차례가 없다` };
        const r = policy.retro; const end = due.retro;
        const since = end.getTime() - r.windowH * 3_600_000;
        const ledger = deps.ledger(since, end.getTime());
        mkdirSync(dir(), { recursive: true });
        const promoFile = join(dir(), 'promotions.jsonl');
        const proposed = readJsonl<{ at: string; cause: string }>(promoFile).filter(p => Date.parse(p.at) >= end.getTime() - 86_400_000 && Date.parse(p.at) < since);
        const rt = buildRetro({ ledger, lands: deps.lands(since, end.getTime()), promotedRules: promotedCount(proposed, ledger, policy.ledger.cos), policy, slot: target, hq: r.cardTo, now: ctx.now });
        const prose = await deps.prose(rt, ctx.now).catch(() => null);
        const file = join(dir(), `${target}.md`);
        writeFileSync(file, renderRetro(rt, prose ?? {}));
        for (const a of rt.agenda) appendFileSync(join(dir(), r.agendaFile), `${JSON.stringify(a)}\n`);
        for (const p of rt.promotions) appendFileSync(promoFile, `${JSON.stringify({ at: ctx.now.toISOString(), slot: target, cause: p.cause, target: p.target, count: p.count })}\n`);
        const card = deps.post(`qa-retro:card:${target}`, r.cardTo, cardOf(rt, file), 'report');
        const sent: string[] = []; const refused: string[] = [];
        for (const u of rt.upstream) {
          const why = deps.lintCell({ id: u.id, owner: u.owner, doneProof: u.doneProof }, ctx.now);
          if (why.length) { refused.push(`${u.id}: ${why[0]!.slice(0, 120)}`); continue; }
          const body = [`[COS · 상류 칸 제안 · qa-retro ${target}] ${u.title}`, u.body,
            `추가(BRD 판단): eln release checklist add ${u.id} '${u.title.replace(/'/gu, '')}' --owner ${u.owner} --kind code --proof-universe ${u.doneProof.universe} --proof-command "${u.doneProof.command}"`, `회고: ${file}`].join('\n');
          const id = deps.post(`qa-retro:upstream:${u.id}`, r.upstreamTo, body, 'request');
          if (id !== false) sent.push(u.id);
        }
        return {
          ok: true,
          line: `${target} 회고 · 질문 ${rt.kpi.questions} · 상위 꼴 ${rt.patterns.slice(0, 3).map(p => `${p.cause}×${p.count}`).join(' ') || '—'} · 승격 ${rt.promotions.length} · 상류 ${sent.length}${refused.length ? ` (칸 문 거절 ${refused.join(' · ')})` : ''} · 카드 ${card === false ? '실패' : card === null ? '이미' : `#${card}`} · 문장 ${prose?.model ?? '템플릿'}`,
          ref: file, undo: '없음 — 회고 페이지는 덧쓰기 없음(같은 창은 한 번) · 제안은 BRD·OP 판단',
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
        const proposed = readJsonl<{ at: string; cause: string }>(join(dir(), 'promotions.jsonl')).filter(p => Date.parse(p.at) >= since - 86_400_000 && Date.parse(p.at) < since);
        const kpi24 = kpiOf(ledger, deps.lands(since, end.getTime()), promotedCount(proposed, ledger, policy.ledger.cos));
        const d = { date, retros, agenda, kpi24, breaches24: kpiBreachesOf(kpi24, r.kpi), patterns24: patternsOf(ledger.rows) };
        const file = join(dir(), `${date}-daily.md`);
        writeFileSync(file, renderDaily(d));
        const card = deps.post(`qa-retro:daily:${date}`, r.cardTo, dailyCardOf(d, file), 'report');
        return { ok: true, line: `${date} 하루 회고 · 4시간 회고 ${retros.length}장 · 안건 ${agenda.length} · 질문/착지 ${kpi24.questionsPerLand ?? '모름'} · 카드 ${card === false ? '실패' : card === null ? '이미' : `#${card}`}`, ref: file, undo: '없음 — 하루 한 장' };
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
