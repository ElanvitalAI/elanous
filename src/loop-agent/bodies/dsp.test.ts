import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseKnowhowItems } from '../../seat-loop/seat-knowhow.js';
import { loadCard } from '../card.js';
import { emptyAgentState, fileAgentMemory } from '../memory.js';
import { claimedWithoutTurn } from '../../kit/work-pull/claim-for.js';
import { loadIncidentPolicy, readIncidents } from '../../kit/incident/index.js';
import { isActionAnswer, tickAgent, voiceAgent, type AgentPorts, type VoiceLlm, type VoiceMessage } from '../runtime.js';
import { createBody, pairs, parseTarget, target, type Cell, type Hand, type DspDeps, type Hint } from './hand-steward.js';

function rng(seed: number): () => number { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const T0 = new Date('2026-11-27T10:00:00Z');

// Seeded federation: idle / working / judge hands · ready / blocked / umbrella / owned cells. step() = every hinted hand
// claims its cell on `eln work next` (owner set, hand working, hint gone).
function world(seed: number, opts: { brokenHint?: boolean } = {}) {
  const r = rng(seed);
  const hands: Array<{ seat: string; state: Hand['state']; since?: number; judge?: boolean; cell?: string }> = [];
  const nIdle = 2 + Math.floor(r() * 3);
  for (let i = 0; i < nIdle; i++) hands.push({ seat: `UX-H${seed}${i}`, state: 'idle', since: T0.getTime() - (10 + Math.floor(r() * 50)) * 60_000 });
  hands.push({ seat: 'JUD-B', state: 'idle', since: T0.getTime() - 90 * 60_000, judge: true });
  hands.push({ seat: `TC-H${seed}`, state: 'working', cell: 'BUSY-1' });
  const cells: Array<Cell & { owner?: string }> = [];
  const nReady = 1 + Math.floor(r() * 4);
  for (let i = 0; i < nReady; i++) cells.push({ id: `RDY-${seed}-${i}`, title: `ready ${i}`, status: 'yellow', priority: r() < 0.4 ? 'P0' : 'P1', paths: i % 2 ? ['src/els/server.ts'] : ['docs/x.md'] });
  cells.push({ id: 'PRE-OPEN', title: 'pred', status: 'yellow', owner: 'TC-H9', paths: [] });
  cells.push({ id: `BLOCKED-${seed}`, title: 'blocked', status: 'yellow', predecessors: ['PRE-OPEN'], paths: [] });
  cells.push({ id: `UMB-${seed}`, title: 'umbrella', status: 'yellow', dispatchKind: 'umbrella', paths: [] });
  cells.push({ id: 'BUSY-1', title: 'busy', status: 'yellow', owner: `TC-H${seed}`, paths: [] });
  const hints: Record<string, Hint> = {};
  const mails: Array<{ key: string; to: string; body: string }> = []; const models: string[] = [];
  const deps: DspDeps = {
    readHands: () => hands.map(h => ({ ...h })),
    readCells: () => ({ version: '0.3.40', cells: cells.map(c => ({ ...c })) }),
    readHints: () => ({ ...hints }),
    hint: (cell, seat) => { if (opts.brokenHint) throw new Error('EACCES priority-order.json'); hints[cell] = { seat, until: new Date(T0.getTime() + 45 * 60_000).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: (seat, cell) => { const tier = cell.paths.some(p => p.includes('els/server')) ? 'hard' : 'easy'; models.push(`${seat}:${cell.id}:${tier}`); return { line: `model: ${tier}`, tier }; },
    post: (key, to, body) => { if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 600 + mails.length; },
    wake: () => 'wake typed',
  };
  const step = () => {
    for (const [cell, h] of Object.entries(hints)) {
      const hand = hands.find(x => x.seat === h.seat)!; const c = cells.find(x => x.id === cell)!;
      c.owner = h.seat; hand.state = 'working'; hand.cell = cell; delete hints[cell];
    }
  };
  return { hands, cells, hints, mails, models, deps, step, nIdle, nReady };
}

function harness(seed: number, opts: { brokenHint?: boolean; llm?: VoiceLlm } = {}) {
  const root = mkdtempSync(join(tmpdir(), `hs-${seed}-`));
  const card = loadCard('dsp');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = []; const spoken: string[] = [];
  const ports: AgentPorts = { memory, post(key, to, body) { if (posts.some(p => p.key === key)) return null; posts.push({ key, to, body }); return 900 + posts.length; },
    beat: () => {}, speak: l => { spoken.push(l); }, llm: opts.llm ?? null };
  const w = world(seed, opts);
  const body = createBody({ stateRoot: root, card }, w.deps);
  return { root, card, memory, posts, spoken, ports, body, ...w };
}

describe('dsp card', () => {
  test('card loads · address = id upper · knowhow parses', () => {
    const c = loadCard('dsp');
    expect(c).toMatchObject({ id: 'dsp', address: 'DSP', supervisor: 'OP', name: 'DSP (배정자)', kpi: { name: 'idle_hands_with_ready_cells', dir: 'at_most', target: 0 } });
    expect(c.rights.actions).toEqual(['assign', 'unassign', 'claim-for', 'unclaim', 'release-unhealthy-lease', 'risk-report-answer']);
    const kh = readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/dsp/knowhow.md'), 'utf8');
    expect(parseKnowhowItems(kh, 'DSP').length).toBeGreaterThanOrEqual(3);
  });
  test('pairs: longest idle first · P0 first · never judge / umbrella / blocked / owned', () => {
    const hands: Hand[] = [{ seat: 'A', state: 'idle', since: 2 }, { seat: 'B', state: 'idle', since: 1 }, { seat: 'J', state: 'idle', since: 0, judge: true }];
    const cells: Cell[] = [{ id: 'X1', title: '', status: 'yellow', priority: 'P1', paths: [] }, { id: 'X0', title: '', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'U', title: '', status: 'yellow', dispatchKind: 'umbrella', paths: [] }, { id: 'B', title: '', status: 'yellow', predecessors: ['Z'], paths: [] }];
    expect(pairs(hands, cells, {}).map(p => target(p.cell.id, p.hand.seat))).toEqual(['X0@B', 'X1@A']);
    expect(pairs(hands, cells, { X0: { seat: 'B', until: 'x' } }).map(p => target(p.cell.id, p.hand.seat))).toEqual(['X1@A']);
    expect(parseTarget('RDY-1@ux-h1')).toEqual({ cell: 'RDY-1', seat: 'UX-H1' });
  });
});

describe('dsp sim: idle hand → wake → pull hint → KPI', () => {
  for (const seed of [1, 5, 11]) {
    test(`seed ${seed}`, async () => {
      const h = harness(seed);
      const want = Math.min(h.nIdle, h.nReady);
      const r1 = await tickAgent(h.card, h.body, h.ports, T0);
      expect(r1.kpi).toBe(want); expect(r1.breach).toBe('new');
      expect(r1.acted.length).toBe(Math.min(7, want)); // max_per_tick 7 (ASSIGN-ACTIVE · was 3)
      expect(h.mails.every(m => /`eln work next`/u.test(m.body) && /model: (hard|easy)/u.test(m.body))).toBe(true);
      expect(h.models.length).toBe(r1.acted.length);
      // hinted hands are in progress: KPI already counts only unhinted pairs
      let t = T0.getTime(); let r = r1;
      for (let i = 0; i < 4 && (r.kpiOk !== true || i === 0); i++) { h.step(); t += 10 * 60_000; r = await tickAgent(h.card, h.body, h.ports, new Date(t)); }
      expect(r.kpi).toBe(0); expect(r.kpiOk).toBe(true);
      expect(h.spoken.some(l => l.startsWith('✅'))).toBe(true);
      expect(h.cells.filter(c => c.owner && c.id.startsWith('RDY-')).length).toBe(want);
      expect(h.cells.find(c => c.id.startsWith('UMB-'))!.owner).toBeUndefined();
      expect(h.cells.find(c => c.id.startsWith('BLOCKED-'))!.owner).toBeUndefined();
      expect(h.hands.find(x => x.seat === 'JUD-B')!.state).toBe('idle');
      const acts = h.memory.cases(200).filter(c => c.kind === 'act');
      expect(acts.every(c => (c.extra as { undo?: string } | undefined)?.undo?.startsWith('unassign '))).toBe(true);
      expect(h.posts.filter(p => p.key.startsWith('kpi-breach')).length).toBe(0);
    });
  }
  test('a hint the body cannot write → idle hands stay → exactly one L0 card to OP', async () => {
    const h = harness(4, { brokenHint: true });
    let t = T0.getTime();
    for (let i = 0; i < 6; i++) { await tickAgent(h.card, h.body, h.ports, new Date(t)); h.step(); t += 20 * 60_000; }
    const l0 = h.posts.filter(p => p.key.startsWith('kpi-breach'));
    expect(l0.length).toBe(1); expect(l0[0]!.to).toBe('OP');
    expect(h.memory.cases(200).some(c => c.kind === 'act-failed')).toBe(true);
  });
});

function fakeLlm(): VoiceLlm {
  return {
    async complete(_system, user) {
      const said = user.slice(user.lastIndexOf('## 받은 말'));
      const t = /\b([A-Z]+-\d+-\d+@[A-Z]+-H\d+)\b/u.exec(said)?.[1];
      if (/걸어/u.test(said) && t) return { model: 'fake', text: JSON.stringify({ reply: `${t} 를 건다.`, actions: [{ cmd: 'act', action: 'assign', target: t }] }) };
      if (/쪼개/u.test(said)) return { model: 'fake', text: JSON.stringify({ reply: '쪼개기는 OP 몫이다.', actions: [{ cmd: 'split', cell: 'RDY-1-0' }] }) };
      const kpi = /idle_hands_with_ready_cells (\d+)/u.exec(user)?.[1];
      const idle = /놀고 있는 손 (\d+)/u.exec(user)?.[1];
      return { model: 'fake', text: JSON.stringify({ reply: `짝 안 지은 손 ${kpi ?? '?'} · 놀고 있는 손 ${idle ?? '?'} — 힌트를 걸고 있다.`, actions: [] }) };
    },
  };
}
const msg = (id: number, from: string, body: string): VoiceMessage => ({ id, from, body, at: T0.toISOString(), channel: 'els:ws:supervisors', thread: 'els:ws:supervisors' });

describe('dsp voice (fake LLM)', () => {
  test('answers from facts · assigns inside rights · refuses a split and escalates to OP', async () => {
    const h = harness(2, { llm: fakeLlm() });
    const deps = { card: h.card, body: h.body, ports: h.ports, now: T0 };
    const r1 = await voiceAgent(deps, msg(1, 'OP', '지금 뭐 하고 있어? 왜 KPI 가 안 좋아?'));
    expect(r1.folded).toBe(false);
    expect(r1.reply).toMatch(/짝 안 지은 손 \d+ · 놀고 있는 손 \d+/u);
    const hand = h.hands.find(x => x.state === 'idle' && !x.judge)!; const cell = h.cells.find(c => c.id.startsWith('RDY-'))!;
    const t = target(cell.id, hand.seat);
    const r2 = await voiceAgent(deps, msg(2, 'OP', `${t} 걸어`));
    expect(r2.actions).toContain(`act:assign:${t}`.replace(/[^A-Za-z0-9._:=-]/gu, '_'));
    expect(h.hints[cell.id]?.seat).toBe(hand.seat);
    const r3 = await voiceAgent(deps, msg(3, 'OPC', 'RDY 칸 쪼개줘'));
    expect(r3.escalated).toBe(true);
    expect(h.posts.some(p => p.to === 'OP' && p.key.startsWith('voice-esc:'))).toBe(true);
  });
});

// VOICE-BUDGET-NOT-ACTIONS (대표 11-30 09:4x) → MAIL-CAPS-IMPORTANCE (대표 12-01): no voice count at all. Live 21:12Z~: every hand
// answering a hint folded «예산 초과(6/h)» — nobody could act on «return my cell to the pool».
describe('voice budget = reports only (VOICE-BUDGET-NOT-ACTIONS)', () => {
  test('isActionAnswer: a seat acted on inside the hour (CELL@SEAT · SEAT) — not planned rows, not older ones', () => {
    const st = emptyAgentState();
    st.acted = { 'assign:RDY-1@HAND-07': '2026-11-27T09:30:00.000Z', 'wake:HAND-09': '2026-11-27T09:59:00.000Z', 'planned:assign:RDY-2@HAND-11': '2026-11-27T09:59:00.000Z', 'assign:RDY-3@HAND-12': '2026-11-27T08:59:00.000Z' };
    expect(['HAND-07', 'hand-09', 'HAND-11', 'HAND-12', 'OP', ''].map(s => isActionAnswer(st, s, T0))).toEqual([true, true, false, false, false, false]);
  });
  test('MAIL-CAPS-IMPORTANCE: no report count — OP ×7 and a stranger all get a turn · a hinted hand answering still acts', async () => {
    const h = harness(3, { llm: fakeLlm() });
    const deps = { card: h.card, body: h.body, ports: h.ports, now: T0 };
    const r0 = await tickAgent(h.card, h.body, h.ports, T0);
    const hinted = Object.values(h.hints)[0]!.seat;
    expect(r0.acted.length).toBeGreaterThan(0);
    const up: boolean[] = [];
    for (let i = 0; i < 7; i++) up.push((await voiceAgent(deps, msg(10 + i, 'OP', '지금 뭐 하고 있어?'))).folded);
    expect(up).toEqual([false, false, false, false, false, false, false]);
    const a = await voiceAgent(deps, msg(20, hinted, 'WIP 가 있어 못 잡는다 — 풀로 돌려 달라'));
    expect(a.folded).toBe(false);
    const b = await voiceAgent(deps, msg(21, 'PEER-SEAT-9', '상태 보고'));
    expect(b.folded).toBe(false);
    expect(b.reply).not.toContain('예산 초과');
  });
  test('a hand answer that folds (no LLM) is an incident — voice-action-folded:<agent>, merged, never silent', async () => {
    const h = harness(4);
    const io = { stateRoot: h.root, policy: loadIncidentPolicy().policy! };
    const ports = { ...h.ports, incidents: io };
    await tickAgent(h.card, h.body, ports, T0);
    const hinted = Object.values(h.hints)[0]!.seat;
    const deps = { card: h.card, body: h.body, ports, now: T0 };
    expect((await voiceAgent(deps, msg(30, hinted, '못 잡는다'))).folded).toBe(true);
    expect((await voiceAgent(deps, msg(31, hinted, '다시: 못 잡는다'))).folded).toBe(true);
    expect((await voiceAgent(deps, msg(32, 'OP', '상태?'))).folded).toBe(true);
    const inc = readIncidents(io).filter(i => i.key === 'voice-action-folded:dsp');
    expect(inc.length).toBe(1);
    expect(inc[0]!.meta.count).toBe(2);
    expect(inc[0]!.owner).toBe('DSP'); // DSP-DISPATCHER: the agent's address
  });
});

// ASSIGN-ACTIVE ① (대표 11-30 09:5x): a claim-for with no turn for claim_start_min → unclaim → the next hand.
describe('claimedWithoutTurn (kit/work-pull/claim-for)', () => {
  const at = (m: number) => new Date(T0.getTime() + m * 60_000).toISOString();
  const ms = (m: number) => T0.getTime() + m * 60_000;
  test('idle since before the claim · past 10 min · inside the 45 min hold · not already unclaimed', () => {
    const acted = { 'claim-for:C1@H1': at(0), 'claim-for:C2@H2': at(0), 'claim-for:C3@H3': at(5), 'claim-for:C4@H4': at(0), 'unclaim:C4@H4': at(11), 'claim-for:C5@H5': at(-50) };
    const hands: Hand[] = [{ seat: 'H1', state: 'idle', since: ms(-30) }, { seat: 'H2', state: 'working' }, { seat: 'H3', state: 'idle', since: ms(-30) }, { seat: 'H4', state: 'idle', since: ms(-30) }, { seat: 'H5', state: 'idle', since: ms(-60) }];
    expect(claimedWithoutTurn(acted, hands, ms(12), 10, 45).map(x => `${x.cell}@${x.seat}`)).toEqual(['C1@H1']);
    // a pane that turned after the claim and is idle again started (since moved past the claim)
    expect(claimedWithoutTurn({ 'claim-for:C1@H1': at(0) }, [{ seat: 'H1', state: 'idle', since: ms(3) }], ms(12), 10, 45)).toEqual([]);
  });
});

// DECISION-TIERS-COORDINATOR-OWN (대표 12-02 14:4x): DSP «기술 막힘은 TC → L0 OP» (#266653 · #266483) — the voice names the owner
// and the card goes there · an unknown / own address falls back to the L0 · the prompt carries the owners line.
describe('dsp voice escalate «to» (decision routing)', () => {
  test('to TC → TC (not OP) · to a hand or itself → L0 OP · the rights prompt names the owners', async () => {
    let system = '';
    const llm: VoiceLlm = {
      async complete(sys, user) {
        system = sys;
        const said = user.slice(user.lastIndexOf('## 받은 말'));
        const to = /to=(\S+)/u.exec(said)?.[1];
        return { model: 'fake', text: JSON.stringify({ reply: '배정 밖이다.', actions: [{ cmd: 'escalate', why: '배정 밖 판단', ...(to ? { to } : {}) }] }) };
      },
    };
    const h = harness(5, { llm });
    const deps = { card: h.card, body: h.body, ports: h.ports, now: T0 };
    const r1 = await voiceAgent(deps, msg(11, 'LAND-GRAPH', 'ratchet preflight 실패 to=TC'));
    expect(r1.escalated).toBe(true);
    expect(h.posts.filter(p => p.key.startsWith('voice-esc:')).map(p => p.to)).toEqual(['TC']);
    expect(h.posts.at(-1)!.body.startsWith('[DSP (배정자) → TC] LAND-GRAPH')).toBe(true);
    await voiceAgent(deps, msg(12, 'HAND-07', '모르는 곳 to=HAND-07'));
    await voiceAgent(deps, msg(13, 'HAND-08', '자기 자신 to=DSP'));
    await voiceAgent(deps, msg(14, 'HAND-09', '대상 없음'));
    expect(h.posts.filter(p => p.key.startsWith('voice-esc:')).map(p => p.to)).toEqual(['TC', 'OP', 'OP', 'OP']);
    expect(system).toContain('조율자 몫이면 "to":"<주인>"');
    expect(system).toContain('→TC');
  });
});
