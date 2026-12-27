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
//   QA-RETRO-APPLY (E4 · QA-RETRO-APPLY) — 처방 → 규칙 적용 → 다음 창 꼴 감소: 05–09 four `block:decision:-` blocks on OP answered by OP
//                    with table rule A-release → the 09 tick promotes it (ledger row ⊕ the steward override file) → the REAL steward
//                    policy reader (readStewardMailPolicy on that override) ⊕ decideBlockAnswer now answers 09–13's four blocks (built-in
//                    alone waits) → the 13 page «승격 효과» = 사람 답 4 → 사람 앞 0 · `eln qa revoke` empties the override → the table waits again.
//   QA-RETRO-OP-DUE — the daily delivers 2 agenda items to OP as kind decision · OP records one (qa-agenda ref) · 8h later ONE OP KPI
//                    signal to CLAUDE-OP for the other · the next retro sends nothing more.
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
import type { TableRule } from '../../../kit/qa-ledger/apply.js';
import { runQaRevokeCli } from '../../../kit/qa-ledger/qa-cli.js';
import { PROMOTED_RULES_KEY, readStewardMailPolicy } from '../../../kit/mail-route/steward-mail.js';
import { decideBlockAnswer } from '../../../kit/mail-route/block-answer.js';
import { stringify as toYaml } from 'yaml';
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
interface World { src: SimSources; lands: number; posts: Array<{ key: string; to: string; body: string; kind?: string }>; lint: string[]; cells?: string[]; overlay?: string; decided?: Set<string> }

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
    post: (key, to, b, kind) => { if (w.posts.some(p => p.key === key)) return null; w.posts.push({ key, to, body: b, kind }); return w.posts.length; },
    lintCell: c => { w.lint.push(`${c.id}:${c.owner}:${c.doneProof.universe}`); return []; },
    prose: async () => null,
    blockTable: () => { const b = readStewardMailPolicy({ override: w.overlay ?? join(state, 'no-override.yaml') }).blockAnswer; return { rules: b.rules.map(x => ({ pattern: x.pattern, when: { ...x.when } as Record<string, string | boolean>, action: x.action })), answers: Object.keys(b.answers) }; },
    writePromoted: rules => writeOverlay(w, state, rules),
    cellExists: id => (w.cells ?? []).includes(id),
    addCell: c => { (w.cells ??= []).push(c.id); return '0.4.2'; },
    opDecided: () => w.decided ?? new Set(),
  };
  const b = createQaRetroBody({ stateRoot: state, card: gb.card }, deps);
  const p: AgentPorts = { memory: fileAgentMemory(state, gb.card.id, gb.card.supervisor), post: () => null, beat: () => {} };
  return { gb, tick: (at: number): Promise<TickReport> => tickAgent(gb.card, b, p, new Date(at), { graph: GRAPH_BODY_TICK, ...(gb.card.policies ? { policies: gb.card.policies } : {}) }) };
}

/** The sim's steward override file (the live door writes <state>/msg/steward-mail.yaml the same way). */
function writeOverlay(w: World, state: string, rules: readonly TableRule[]): string | null {
  w.overlay = join(state, 'msg-steward-mail.yaml');
  writeFileSync(w.overlay, rules.length ? toYaml({ [PROMOTED_RULES_KEY]: { rules } }) : '{}\n');
  return null;
}

/** n `block:decision:-` blocks on OP in [h:10, h:50) — answered by OP with the table rule A-release, or open (the steward answers). */
function decisionBlocks(src: SimSources, h: number, n: number, seed: number, answeredBy: 'OP' | null): void {
  for (let i = 0; i < n; i++) {
    const t = local(h, 10 + i * 10); const cell = `DEC-${seed}-${h}-${i}`;
    src.blocks.push({ op: 'block', at: iso(t), version: '0.4.2', cell, by: `HAND-${1 + ((seed + i) % 9)}`, on: 'OP', kind: 'decision', reason: 'which way?' });
    if (answeredBy) src.answers.push({ at: iso(t + 5 * MIN), version: '0.4.2', cell, blockAt: iso(t), by: answeredBy, pattern: 'A', action: 'release', auto: false, source: 'work-answer' });
  }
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
        if (!text.includes('**상류 칸 제안 2 → BRD**')) return fail('upstream-2', `seed ${seed}`);
        if (brd.length !== 2 || !brd.every(m => m.key.startsWith('qa-retro:upstream:QA-UP-'))) return fail('brd-mail', `seed ${seed}: ${JSON.stringify(brd.map(p => p.key))}`);
        if (w.lint.length !== 2 || !w.lint.every(l => l.endsWith(':ops-synthetic'))) return fail('cell-door', `seed ${seed}: ${JSON.stringify(w.lint)}`);
        if (card.length !== 1 || card[0]!.key !== 'qa-retro:card:20261130-09') return fail('op-card', `seed ${seed}: ${JSON.stringify(card.map(p => p.key))}`);
        const lines = card[0]!.body.split('\n');
        if (!lines[0]!.startsWith('[COS · 질문 회고 20261130-09] 질문 60 · 상위 꼴 3: ') || !lines[0]!.includes('제안 5(승격 3 · 상류 칸 2)')) return fail('card-head', `seed ${seed}: ${lines[0]}`);
        if (JSON.stringify(lines.slice(1).map(l => l.slice(0, 2))) !== JSON.stringify(['① ', '② ', '③ ', '④ ', '⑤ '])) return fail('card-five', `seed ${seed}: ${JSON.stringify(lines.slice(1))}`);
        const expectedKpi = [7, 7.3, 7, 7.5, 7.8, 6.8, 6.3, 6.8, 7][seed - 1];
        if (expectedKpi !== undefined && r1.kpi !== expectedKpi) return fail('kpi', `seed ${seed}: ${r1.kpi}`);
        if (agenda.length !== 6 || agenda.filter(a => a.kind === 'org').length !== 5) return fail('agenda', `seed ${seed}: ${JSON.stringify(agenda)}`);
        if (r2.acted.length !== 0 || w.posts.length !== 3) return fail('idempotent', `seed ${seed}: ${JSON.stringify(r2.acted)} ${w.posts.length}`);
        // QA-RETRO-APPLY: ✋ «same answer» = a seat resolved (free answer) → never a table rule; upstream cells are registered
        if (!text.includes('**자동 승격 0**') || !text.includes('- 자동 승격 안 함 `hand:DEPENDENCY_WAIT` — 답이 표 규칙이 아니다')) return fail('apply-skip-hand', `seed ${seed}: ${text.split('### 적용')[1]?.slice(0, 500)}`);
        if ((w.cells ?? []).length !== 2 || !brd.every(m => m.body.startsWith('[COS · 상류 칸 등록 · 판 0.4.2 · qa-retro 20261130-09]'))) return fail('cell-added', `seed ${seed}: ${JSON.stringify(w.cells)} ${brd[0]?.body.split('\n')[0]}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'QA-RETRO-APPLY',
    title: 'E4 처방 → 규칙 적용 → 다음 창 꼴 감소: 4 block:decision:- answered A-release by OP → the 09 tick promotes it (ledger ⊕ override) → the real steward table answers 09–13 (built-in alone waits) → 13 page «승격 효과» 사람 답 4 → 사람 앞 0 · revoke → waits again',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `apply-${seed}`); const seatState = join(state, 'seat-state'); mkdirSync(seatState, { recursive: true });
        const src: SimSources = { hands: [], blocks: [], answers: [], judge: [] };
        decisionBlocks(src, 5 + (seed % 3), 4, seed, 'OP');
        const w: World = { src, lands: 4, posts: [], lint: [] };
        const b = body(state, seatState, w);
        await b.tick(local(9, 7));
        const p9 = readFileSync(join(retroDir(seatState), '20261130-09.md'), 'utf8');
        const ledger = readFileSync(join(retroDir(seatState), 'applied.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { op: string; cause: string; rule?: TableRule });
        if (!p9.includes('**자동 승격 1**') || !p9.includes('- `block:decision:-` → 표 규칙 A-release when {"kind":"decision"} · 같은 규칙 100% · 4회')) return fail('promoted', `seed ${seed}: ${p9.split('### 적용')[1]?.slice(0, 500)}`);
        if (JSON.stringify(ledger.map(r => [r.op, r.cause])) !== JSON.stringify([['promote', 'block:decision:-'], ['cell', 'block:decision:-']])) return fail('ledger', `seed ${seed}: ${JSON.stringify(ledger)}`);
        if (!p9.includes('승격된 규칙 1')) return fail('kpi-promoted', `seed ${seed}`);
        // the steward reads the override through its own reader → the next window's blocks get the table answer
        const facts = { kind: 'decision', about: '', otherWip: false, ownPr: false, otherWriter: 'none' as const, cellPr: false };
        const builtinOnly = readStewardMailPolicy({ override: join(state, 'none.yaml') }).blockAnswer;
        const withOverlay = readStewardMailPolicy({ override: w.overlay! }).blockAnswer;
        const probe = { version: '0.4.2', cell: 'PROBE', by: 'HAND-1', on: 'OP', at: iso(local(9, 30)), kind: 'decision' };
        if (decideBlockAnswer(probe, facts, builtinOnly).verdict !== 'wait') return fail('builtin-waits', `seed ${seed}`);
        decisionBlocks(src, 10, 4, seed, null);
        for (const blk of src.blocks.filter(x => x.at >= iso(local(9, 0)))) {
          const d = decideBlockAnswer({ version: blk.version, cell: blk.cell, by: blk.by, on: blk.on, at: blk.at, kind: blk.kind }, facts, withOverlay);
          if (d.verdict !== 'answer' || d.pattern !== 'A' || d.action !== 'release') return fail('table-answers', `seed ${seed}: ${JSON.stringify(d)}`);
          src.answers.push({ at: iso(Date.parse(blk.at) + MIN), version: blk.version, cell: blk.cell, blockAt: blk.at, by: 'COS', pattern: d.pattern, action: d.action, auto: true, source: 'steward:mail' });
        }
        await b.tick(local(13, 7));
        const p13 = readFileSync(join(retroDir(seatState), '20261130-13.md'), 'utf8');
        ctx.recorder.event('sup:qa-retro-apply', { seed, overlay: readFileSync(w.overlay!, 'utf8'), effect: p13.split('**승격 효과**')[1]?.split('\n')[1] });
        if (!p13.includes('- `block:decision:-` (규칙 A-release · 적용 20261130-09) — 적용 전 창 4건(사람 답 4) → 이번 창 4건(표 답 4 · 사람 앞 0)')) return fail('effect', `seed ${seed}: ${p13.split('### 적용')[1]?.slice(0, 400)}`);
        if (!p13.includes('**자동 승격 0**')) return fail('no-repromote', `seed ${seed}`);
        const out: string[] = [];
        const rc = await runQaRevokeCli('block:decision:-', 'sim: 해제 확인', { log: (l: string) => out.push(l), error: (l: string) => out.push(l) }, { seatState, by: 'OP', writePromoted: rules => writeOverlay(w, state, rules) });
        if (rc !== 0 || decideBlockAnswer(probe, facts, readStewardMailPolicy({ override: w.overlay! }).blockAnswer).verdict !== 'wait') return fail('revoke', `seed ${seed}: ${rc} ${out.join(' | ')}`);
      }
      return { ok: true };
    },
  },
  {
    id: 'QA-RETRO-OP-DUE',
    title: 'the daily delivers 2 agenda items to OP (kind decision) · OP records one · 8h later one OP KPI signal to CLAUDE-OP for the other · then nothing more',
    async run(ctx) {
      for (const seed of seeds(ctx.seed)) {
        const state = join(ctx.universeRoot, `due-${seed}`); const seatState = join(state, 'seat-state'); const dir = retroDir(seatState); mkdirSync(dir, { recursive: true });
        const stack = (h: number, text: string, kind: string, refs: string[]) => JSON.stringify({ at: iso(local(h, 8)), retro: `20261130-${String(h).padStart(2, '0')}`, kind, text, refs });
        writeFileSync(join(dir, 'agenda.jsonl'), [stack(13, `KPI 기준 밖 — 질문/착지 ${30 + seed} > 15 (목표값 조정 또는 상류 수리)`, 'kpi', []), stack(17, `KPI 기준 밖 — 질문/착지 ${31 + seed} > 15 (목표값 조정 또는 상류 수리)`, 'kpi', []),
          stack(17, 'hand:DEPENDENCY_WAIT 1차 답 주인 이관(TC 9 → COS 표)', 'org', ['hand:DEPENDENCY_WAIT'])].join('\n') + '\n');
        const w: World = { src: { hands: [], blocks: [], answers: [], judge: [] }, lands: 3, posts: [], lint: [] };
        const b = body(state, seatState, w);
        await b.tick(local(21, 7));
        const dec = w.posts.find(p => p.key === 'qa-retro:daily:20261130');
        const refs = [...(dec?.body ?? '').matchAll(/qa-agenda:20261130:[0-9a-f]{8}/gu)].map(m => m[0]);
        if (!dec || dec.kind !== 'decision' || !dec.body.includes('[COS · OP 결정 대기 · 조직·KPI 하루 회고 20261130] 안건 2') || new Set(refs).size !== 2) return fail('deliver', `seed ${seed}: ${dec?.kind} ${dec?.body}`);
        w.decided = new Set([refs[0]!]);
        await b.tick(local(1, 7, 31));                                    // 4h after delivery — not yet past 2 windows
        if (w.posts.some(p => p.to === 'CLAUDE-OP')) return fail('too-early', `seed ${seed}`);
        await b.tick(local(5, 7, 31));                                    // 8h after delivery
        const sig = w.posts.filter(p => p.to === 'CLAUDE-OP');
        if (sig.length !== 1 || sig[0]!.key !== 'qa-retro:op-overdue:20261201-05' || !sig[0]!.body.includes(`안건 1건이 배달 뒤 8시간 넘게 결정 기록 없음 — ${refs[1]}`)) return fail('signal', `seed ${seed}: ${JSON.stringify(sig)}`);
        await b.tick(local(9, 7, 31));
        ctx.recorder.event('sup:qa-retro-op-due', { seed, posts: w.posts.map(p => `${p.to}:${p.key}:${p.kind}`) });
        if (w.posts.filter(p => p.to === 'CLAUDE-OP').length !== 1) return fail('dedupe', `seed ${seed}: ${JSON.stringify(w.posts.map(p => p.key))}`);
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
