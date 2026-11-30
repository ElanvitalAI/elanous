// SIM-WORLD supervisors · QA-LEDGER-3H-RETRO (대표 11-30 09:3x «질문과 답을 차곡차곡 모아 … Bloom 4·5 회고» · 10:0x «4시간» · 09:5x
// «21:00 하루 회고»). Every scene drives the REAL shipped graph body (graphs/triggers/qa-retro.yaml through readGraphBody ⊕
// GRAPH_BODY_TICK), the real shared kind (qa-retro-kind ⊕ kit/qa-ledger ledger ⊕ retro) and the real policy file
// (graphs/policies/qa-retro.yaml) on a temp seat-state root — only the doors (the ledger's source rows · lands · mail · the cell
// door · the LLM) are ports. Seeds 1–5 inside each run vary the shape sizes, seats and order. Expectations are independent
// literals (rule 11).
//   QA-RETRO-60    — 60 questions: three answered-the-same shapes (✋ DEPENDENCY_WAIT → OP resolve · ✋ OWNER_UNKNOWN → TC resolve ·
//                    block question/assign → TC manual) ⊕ one owner-less shape (judge not-signed · never answered) → ONE page
//                    seat-state/OPS/qa-retro/20261130-09.md · 3 promotion proposals · 1 upstream cell proposal → BRD (owner JUD) ·
//                    ONE COS card → OP with the five «체계 회의» lines · the agenda stacks 5 rows (3 promotions ⊕ 1 owner-less shape = org · the unanswered share > 20% = kpi) · the next tick in
//                    the same slot writes nothing.
//   QA-RETRO-QUIET — 2 questions, both answered by the table → a page with 0 proposals · the card still goes (one per window) ·
//                    no BRD mail · no KPI breach line.
//   QA-RETRO-DAILY — the 21:00 tick: the day's six 4h pages ⊕ the stacked agenda → ONE daily page 20261130-daily.md with the
//                    same agenda item counted once (×2) ⊕ ONE daily card → OP ⊕ that window's 4h page.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createQaRetroBody, type QaRetroDeps } from '../../../loop-agent/v3/qa-retro-kind.js';
import { blockRows, buildLedger, handRows, judgeRows, type BlockInput, type HandInput, type JudgeCaseInput, type QaLedger, type SubjectRules } from '../../../kit/qa-ledger/ledger.js';
import { readQaRetroPolicy } from '../../../kit/qa-ledger/policy.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000; // not-policy: unit conversion (the scenario clock unit)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const iso = (ms: number) => new Date(ms).toISOString();
const seeds = (s: number) => [s, s + 1, s + 2, s + 3, s + 4];
/** mulberry32 — the scene's own seeded sequence (never Math.random). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Local 2026-11-30 at h:m (the slot names are local hours). */
const local = (h: number, m = 0, day = 30) => new Date(2026, 10, day, h, m, 0, 0).getTime();

interface SimSources { hands: HandInput[]; blocks: BlockInput[]; answers: Array<{ at: string; version: string; cell: string; blockAt: string; by: string; pattern: string; action: string; auto: boolean; source: string }>; judge: JudgeCaseInput[] }
interface World { src: SimSources; lands: number; posts: Array<{ key: string; to: string; body: string }>; lint: string[] }

const RULES: SubjectRules = { cos: ['COS', 'STEWARD-MAIL'], docPrefixes: ['DOC'], machines: new Set(['JUDGE-BUTLER', 'LAND-GRAPH']) };

function ledgerOf(src: SimSources, sinceMs: number, untilMs: number): QaLedger {
  const inWin = (at: string) => Date.parse(at) >= sinceMs && Date.parse(at) < untilMs;
  return buildLedger(iso(sinceMs), iso(untilMs), [
    { source: 'hand', rows: handRows(src.hands.filter(h => inWin(h.at)), RULES) },
    { source: 'block', rows: blockRows({ rows: src.blocks, answers: src.answers, sinceMs, untilMs, kinds: ['question', 'receipt', 'decision'] }, RULES) },
    { source: 'mail', rows: [] },
    { source: 'judge', rows: judgeRows(src.judge, { sinceMs, untilMs, refusedKinds: ['sign-refused', 'not-signed'], signKinds: ['sign'] }, RULES) },
    { source: 'land', rows: [] },
  ]);
}

function body(state: string, seatState: string, w: World) {
  const gb = readGraphBody('qa-retro');
  const deps: QaRetroDeps = {
    policy: () => readQaRetroPolicy(),
    seatState: () => seatState,
    ledger: (s, u) => ledgerOf(w.src, s, u),
    lands: () => w.lands,
    post: (key, to, b) => { if (w.posts.some(p => p.key === key)) return null; w.posts.push({ key, to, body: b }); return w.posts.length; },
    lintCell: c => { w.lint.push(`${c.id}:${c.owner}:${c.doneProof.universe}`); return []; },
    prose: async () => null,
  };
  const b = createQaRetroBody({ stateRoot: state, card: gb.card }, deps);
  const p: AgentPorts = { memory: fileAgentMemory(state, gb.card.id, gb.card.supervisor), post: () => null, beat: () => {} };
  return { gb, tick: (at: number): Promise<TickReport> => tickAgent(gb.card, b, p, new Date(at), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }) };
}

/** 60 questions in [05:00, 09:00) local: three answered-the-same shapes ⊕ one owner-less shape — sizes vary by seed, total 60. */
function sixty(seed: number): SimSources {
  const rnd = seeded(seed);
  const a = 13 + Math.floor(rnd() * 5);              // 13..17
  const b = 12 + Math.floor(rnd() * 4);              // 12..15
  const c = 12 + Math.floor(rnd() * 4);              // 12..15
  const d = 60 - a - b - c;                          // 13..23 owner-less
  const t0 = local(5, 10); const span = 3.5 * 60 * MIN;
  const at = () => t0 + Math.floor(rnd() * span);
  const hands: HandInput[] = []; const blocks: BlockInput[] = []; const answers: SimSources['answers'] = []; const judge: JudgeCaseInput[] = [];
  let id = 1000 * seed;
  for (let i = 0; i < a; i++) { const t = at(); hands.push({ id: ++id, at: iso(t), from: `HAND-${1 + Math.floor(rnd() * 9)}`, to: 'OP', reason: 'DEPENDENCY_WAIT', body: 'writer?', outcome: { at: iso(t + (2 + Math.floor(rnd() * 5)) * MIN), by: 'OP', how: 'resolve' } }); }
  for (let i = 0; i < b; i++) { const t = at(); hands.push({ id: ++id, at: iso(t), from: `HAND-${1 + Math.floor(rnd() * 9)}`, to: 'TC', reason: 'OWNER_UNKNOWN', body: 'owner?', outcome: { at: iso(t + 3 * MIN), by: 'TC', how: 'resolve' } }); }
  for (let i = 0; i < c; i++) {
    const t = at(); const cell = `CELL-${seed}-${i}`; const by = `HAND-${1 + Math.floor(rnd() * 9)}`;
    blocks.push({ op: 'block', at: iso(t), version: '0.4.2', cell, by, on: 'TC', kind: 'question', about: 'assign', reason: 'assign?' });
    answers.push({ at: iso(t + 11 * MIN), version: '0.4.2', cell, blockAt: iso(t), by: 'TC', pattern: 'manual', action: 'answer', auto: false, source: 'work-answer' });
  }
  for (let i = 0; i < d; i++) judge.push({ at: iso(at()), kind: 'not-signed', subject: `E4-CELL-${seed}-${i}`, why: 'no E4 run', decidedBy: 'JUDGE-BUTLER' });
  // order varies by seed (the ledger sorts by time — the result must not depend on input order)
  const shuffle = <T,>(xs: T[]): T[] => { for (let i = xs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [xs[i], xs[j]] = [xs[j]!, xs[i]!]; } return xs; };
  return { hands: shuffle(hands), blocks: shuffle(blocks), answers, judge: shuffle(judge) };
}

const retroDir = (seatState: string) => join(seatState, 'OPS', 'qa-retro');
const agendaRows = (seatState: string) => { const f = join(retroDir(seatState), 'agenda.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind: string; text: string }) : []; };

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'QA-RETRO-60',
    title: '60 questions (3 same-answer shapes ⊕ 1 owner-less) → one 4h page 20261130-09 · 3 promotions · 1 upstream proposal → BRD (JUD) · one COS card → OP (five lines) · agenda 5 (4 org ⊕ 1 kpi) · same slot again writes nothing',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `s60-${seed}`); const seatState = join(state, 'seat-state'); mkdirSync(seatState, { recursive: true });
        const w: World = { src: sixty(seed), lands: 4, posts: [], lint: [] };
        const b = body(state, seatState, w);
        const T = local(9, 7 + seed);
        const r1 = await b.tick(T);
        const r2 = await b.tick(T + 30 * MIN);
        const page = join(retroDir(seatState), '20261130-09.md');
        const text = existsSync(page) ? readFileSync(page, 'utf8') : '';
        const card = w.posts.filter(p => p.to === 'OP');
        const brd = w.posts.filter(p => p.to === 'BRD');
        const agenda = agendaRows(seatState);
        ctx.recorder.event('sup:qa-retro-60', { seed, acted1: r1.acted, acted2: r2.acted, kpi: r1.kpi, posts: w.posts.map(p => `${p.to}:${p.key}`), lint: w.lint, agenda: agenda.length });
        if (!text.includes('질문 60 ·')) return fail('page-60', `seed ${seed}: ${text.slice(0, 300)}`);
        if (!text.includes('**고정 답 규칙 승격 제안 3**')) return fail('promote-3', `seed ${seed}: ${text.split('### 행동')[1]?.slice(0, 600)}`);
        for (const c of ['`hand:DEPENDENCY_WAIT`', '`hand:OWNER_UNKNOWN`', '`block:question:assign`']) if (!(text.split('**상류 칸 제안')[0] ?? '').split('**고정 답 규칙 승격 제안 3**')[1]?.includes(c)) return fail('promote-shapes', `seed ${seed}: ${c}`);
        if (!text.includes('**상류 칸 제안 1 → BRD**')) return fail('upstream-1', `seed ${seed}`);
        if (brd.length !== 1 || !brd[0]!.key.startsWith('qa-retro:upstream:QA-UP-JUDGE-NOT-SIGNED-')) return fail('brd-mail', `seed ${seed}: ${JSON.stringify(brd.map(p => p.key))}`);
        if (w.lint.length !== 1 || !w.lint[0]!.endsWith(':JUD:ops-synthetic')) return fail('cell-door', `seed ${seed}: ${JSON.stringify(w.lint)}`);
        if (card.length !== 1 || card[0]!.key !== 'qa-retro:card:20261130-09') return fail('op-card', `seed ${seed}: ${JSON.stringify(card.map(p => p.key))}`);
        const lines = card[0]!.body.split('\n');
        if (!lines[0]!.startsWith('[COS · 질문 회고 20261130-09] 질문 60 · 상위 꼴 3: ') || !lines[0]!.includes('제안 4(승격 3 · 상류 칸 1)')) return fail('card-head', `seed ${seed}: ${lines[0]}`);
        if (JSON.stringify(lines.slice(1).map(l => l.slice(0, 2))) !== JSON.stringify(['① ', '② ', '③ ', '④ ', '⑤ '])) return fail('card-five', `seed ${seed}: ${JSON.stringify(lines.slice(1))}`);
        if (r1.kpi !== 15) return fail('kpi', `seed ${seed}: ${r1.kpi}`);
        if (agenda.length !== 5 || agenda.filter(a => a.kind === 'org').length !== 4) return fail('agenda', `seed ${seed}: ${JSON.stringify(agenda)}`);
        if (r2.acted.length !== 0 || w.posts.length !== 2) return fail('idempotent', `seed ${seed}: ${JSON.stringify(r2.acted)} ${w.posts.length}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'QA-RETRO-QUIET',
    title: '2 questions both answered by the table → a page with 0 proposals · the card still goes · no BRD mail · no KPI breach',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `quiet-${seed}`); const seatState = join(state, 'seat-state'); mkdirSync(seatState, { recursive: true });
        const t = local(14, 10 + seed);
        const src: SimSources = { hands: [], judge: [], blocks: [0, 1].map(i => ({ op: 'block' as const, at: iso(t + i * MIN), version: '0.4.2', cell: `Q-${seed}-${i}`, by: 'HAND-2', on: 'OP', kind: 'question', about: 'writer' })),
          answers: [0, 1].map(i => ({ at: iso(t + (i + 1) * MIN), version: '0.4.2', cell: `Q-${seed}-${i}`, blockAt: iso(t + i * MIN), by: 'COS', pattern: 'C', action: 'proceed', auto: true, source: 'steward:mail' })) };
        const w: World = { src, lands: 5, posts: [], lint: [] };
        const r = await body(state, seatState, w).tick(local(17, 9));
        const text = readFileSync(join(retroDir(seatState), '20261130-17.md'), 'utf8');
        ctx.recorder.event('sup:qa-retro-quiet', { seed, acted: r.acted, posts: w.posts.map(p => `${p.to}:${p.key}`) });
        if (!text.includes('질문 2 ·') || !text.includes('**고정 답 규칙 승격 제안 0**') || !text.includes('**상류 칸 제안 0 → BRD**')) return fail('quiet-page', `seed ${seed}: ${text.slice(0, 400)}`);
        if (!text.includes('KPI 는 기준 안')) return fail('no-breach', `seed ${seed}`);
        if (JSON.stringify(w.posts.map(p => p.to)) !== JSON.stringify(['OP'])) return fail('card-only', `seed ${seed}: ${JSON.stringify(w.posts.map(p => p.to))}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'QA-RETRO-DAILY',
    title: 'the 21:00 tick: the day\'s six 4h pages ⊕ stacked agenda → one daily page (a repeated item counted once ×2) ⊕ one daily card → OP ⊕ the 21 page',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `daily-${seed}`); const seatState = join(state, 'seat-state'); const dir = retroDir(seatState); mkdirSync(dir, { recursive: true });
        for (const h of ['01', '05', '09', '13', '17']) writeFileSync(join(dir, `20261130-${h}.md`), `# 질문·답 회고 20261130-${h}\n\n① KPI — 질문 ${seed}\n② 새 루프 에이전트 — 필요 없음\n③ 중복 — 없음\n④ 조직 노이즈 — 없음\n⑤ 조직 변경 제안 — 없음\n`);
        const stack = (h: number, text: string, kind = 'org') => JSON.stringify({ at: iso(local(h, 8)), retro: `20261130-${String(h).padStart(2, '0')}`, kind, text, refs: [] });
        writeFileSync(join(dir, 'agenda.jsonl'), [stack(9, 'hand:DEPENDENCY_WAIT 1차 답 주인 이관(OP 9 → COS 표)'), stack(13, 'hand:DEPENDENCY_WAIT 1차 답 주인 이관(OP 9 → COS 표)'), stack(17, 'KPI 기준 밖 — 질문/착지 31 > 15', 'kpi'), JSON.stringify({ at: iso(local(9, 8, 29)), retro: '20261129-09', kind: 'org', text: '어제 안건', refs: [] })].join('\n') + '\n');
        const t = local(18, 30);
        const src: SimSources = { judge: [], blocks: [], answers: [], hands: [{ id: seed, at: iso(t), from: 'HAND-3', to: 'OP', reason: 'TOOL_DENIED', body: 'x', outcome: { at: iso(t + MIN), by: 'OP', how: 'resolve' } }] };
        const w: World = { src, lands: 2, posts: [], lint: [] };
        const r = await body(state, seatState, w).tick(local(21, 7));
        const dailyFile = join(dir, '20261130-daily.md');
        const daily = existsSync(dailyFile) ? readFileSync(dailyFile, 'utf8') : '';
        ctx.recorder.event('sup:qa-retro-daily', { seed, acted: r.acted, posts: w.posts.map(p => `${p.to}:${p.key}`) });
        if (!daily.includes('그날 4시간 회고 6장(01 · 05 · 09 · 13 · 17 · 21)')) return fail('daily-six', `seed ${seed}: ${daily.slice(0, 300)}`);
        if (!daily.includes('hand:DEPENDENCY_WAIT 1차 답 주인 이관(OP 9 → COS 표) (×2)') || daily.includes('어제 안건')) return fail('daily-agenda', `seed ${seed}: ${daily.split('## A')[1]?.slice(0, 400)}`);
        if (JSON.stringify(w.posts.map(p => `${p.to}:${p.key}`)) !== JSON.stringify(['OP:qa-retro:card:20261130-21', 'OP:qa-retro:daily:20261130'])) return fail('daily-cards', `seed ${seed}: ${JSON.stringify(w.posts.map(p => p.key))}`);
        if (!w.posts[1]!.body.startsWith('[COS · 조직·KPI 하루 회고 20261130] 4시간 회고 6장 · 안건 ')) return fail('daily-card-head', `seed ${seed}: ${w.posts[1]!.body.split('\n')[0]}`);
      }
      return { ok: true };
    },
  },
];
