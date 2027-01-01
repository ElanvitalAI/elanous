import { observeDspEdge } from '../../ux-sim/sim-world/supervisors/dsp-tick-budget-resume.js';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseKnowhowItems } from '../../seat-loop/seat-knowhow.js';
import { loadCard } from '../card.js';
import { emptyAgentState, fileAgentMemory } from '../memory.js';
import { withPolicies } from '../policy-context.js';
import { claimedWithoutTurn } from '../../kit/work-pull/claim-for.js';
import { loadIncidentPolicy, readIncidents, readReadbacks } from '../../kit/incident/index.js';
import { isActionAnswer, tickAgent, voiceAgent, type AgentPorts, type VoiceLlm, type VoiceMessage } from '../runtime.js';
import { createBody, liveDeps, pairs, parseTarget, target, type Cell, type Hand, type DspDeps, type Hint } from './hand-steward.js';
import { fedStatePath, recordFact } from '../../fed-state/ledger.js';
import { answerAskingHands, askingSeatsFromFacts } from '../../kit/work-pull/asking-seats.js';
import { buildWorkerCensus } from '../../worker/census.js';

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
    expect(c.rights.actions).toEqual(['assign', 'unassign', 'claim-for', 'unclaim', 'release-unhealthy-lease', 'requeue-stalled-hand', 'recover-stalled-hand', 'recover-stopped-hand', 'spawn-hand', 'seat-goals', 'risk-report-answer']);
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
      // DSP-KPI-NOT-GREEN-WHEN-EMPTY: with every hand working, a leftover backlog is still demand (red), not min-to-zero
      const leftover = Math.max(0, h.nReady - want);
      expect(r.kpi).toBe(leftover); expect(r.kpiOk).toBe(leftover === 0);
      if (leftover === 0) expect(h.spoken.some(l => l.startsWith('✅'))).toBe(true);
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
  // DSP-KPI-NOT-GREEN-WHEN-EMPTY: a zero-idle pool with a ready backlog must go RED (min(0, 600) = 0 → green is the bug)
  // and the actor must not stand silent — the one action left is a supply request to the supervisor (hands-short).
  test('zero idle hands · 600 ready cells → KPI red · supply request ≥ 1', async () => {
    const h = harness(7);
    h.hands.length = 0; // no idle hands — the pool is starved
    // in-place: h.cells is the closure the body's readCells reads — never reassign the array reference
    for (let k = h.cells.length - 1; k >= 0; k--) if (h.cells[k]!.id.startsWith('RDY-')) h.cells.splice(k, 1); // only the synthetic backlog waits
    for (let i = 0; i < 600; i++) h.cells.push({ id: `W-${i}`, title: `wait ${i}`, status: 'yellow', priority: i % 10 ? 'P1' : 'P0', paths: [] });
    let t = T0.getTime(); const r1 = await tickAgent(h.card, h.body, h.ports, new Date(t));
    expect(r1.kpi).toBe(600);         // the backlog IS the demand — min() must not bury it
    expect(r1.kpiOk).toBe(false);     // RED, not green-on-empty
    expect(r1.breach).toBe('new');
    expect(r1.escalated).toBe(true);  // the supply request escalated to the supervisor on the very first tick
    t += 10 * 60_000; const r2 = await tickAgent(h.card, h.body, h.ports, new Date(t));
    const supply = h.posts.filter(p => p.key.startsWith('dsp:hands-short'));
    expect(supply.length).toBeGreaterThanOrEqual(1); // 행동: 공급(증원) 요청 1회 이상 (일 중복 억제로 두 번째 틱은 조용)
    expect(supply[0]!.to).toBe('OP');
    expect(r2.kpi).toBe(600);         // the red holds while the backlog waits
    // control: a worker surplus (idle > 0 · ready 0) is still 0 / green — nothing waits
    const g = harness(7);
    for (let k = g.cells.length - 1; k >= 0; k--) if (!/^(BUSY|UMB|BLOCKED)/u.test(g.cells[k]!.id)) g.cells.splice(k, 1); // in-place — keep the closure array
    const rg = await tickAgent(g.card, g.body, g.ports, T0);
    expect(rg.kpi).toBe(0); expect(rg.kpiOk).toBe(true);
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
  test('a timed-out action answer gets a second brain turn', async () => {
    let calls = 0;
    const h = harness(4, { llm: { async complete() {
      if (++calls === 1) throw new Error('Antigravity did not finish the answer within 21 seconds.');
      return { model: 'recovered', text: '{"reply":"I will handle it.","actions":[]}' };
    } } });
    await tickAgent(h.card, h.body, h.ports, T0);
    const hinted = Object.values(h.hints)[0]!.seat;
    const result = await voiceAgent({ card: h.card, body: h.body, ports: h.ports, now: T0 }, msg(482669, hinted, 'Please handle my action reply'));
    expect(result.folded).toBe(false);
    expect(result.reply).toContain('I will handle it.');
    expect(calls).toBe(2);
  });
  test('repeated empty or failed brain answers stay folded and raise an incident', async () => {
    for (const mode of ['empty', 'error']) {
      let calls = 0;
      const h = harness(4, { llm: { async complete() { calls++; if (mode === 'error') throw new Error('timeout'); return { model: 'fake', text: '  ' }; } } });
      const io = { stateRoot: h.root, policy: loadIncidentPolicy().policy! };
      const ports = { ...h.ports, incidents: io };
      await tickAgent(h.card, h.body, ports, T0);
      const hinted = Object.values(h.hints)[0]!.seat;
      const result = await voiceAgent({ card: h.card, body: h.body, ports, now: T0 }, msg(482669, hinted, 'Please handle this'));
      expect(result.folded).toBe(true);
      expect(calls).toBe(2);
      expect(readIncidents(io).find(i => i.key === 'voice-action-folded:dsp')?.owner).toBe('DSP');
    }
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

describe('recover-stalled-hand (ELAN-GAP-DSP-DBA2C892D719345E)', () => {
  test('offers recover-stalled-hand when census reports 6 stalled + 6 working (ratio 0.5) and recovers stalled hands', async () => {
    const h = harness(9);
    const stalled = ['STALL-1', 'STALL-2', 'STALL-3', 'STALL-4', 'STALL-5', 'STALL-6'];
    const working = ['WORK-1', 'WORK-2', 'WORK-3', 'WORK-4', 'WORK-5', 'WORK-6'];
    const cells: Cell[] = [
      { id: 'HELD-1', title: 'held 1', status: 'yellow', owner: 'STALL-1', paths: [] },
      { id: 'HELD-2', title: 'held 2', status: 'yellow', owner: 'STALL-2', paths: [] },
      ...working.map(s => ({ id: `WORK-CELL-${s}`, title: s, status: 'yellow' as const, owner: s, paths: [] })),
    ];
    let currentHands: Hand[] = [
      { seat: 'STALL-1', state: 'working', cell: 'HELD-1', since: T0.getTime() - 10 * 60_000 },
      { seat: 'STALL-2', state: 'working', cell: 'HELD-2', since: T0.getTime() - 10 * 60_000 },
      { seat: 'STALL-3', state: 'working', since: T0.getTime() - 10 * 60_000 },
      { seat: 'STALL-4', state: 'working', since: T0.getTime() - 10 * 60_000 },
      { seat: 'STALL-5', state: 'working', since: T0.getTime() - 10 * 60_000 },
      { seat: 'STALL-6', state: 'working', since: T0.getTime() - 10 * 60_000 },
      ...working.map(s => ({ seat: s, state: 'working' as const, cell: `WORK-CELL-${s}`, since: T0.getTime() - 5 * 60_000 })),
    ];
    let stalledSet = new Set(stalled);
    const unclaimed: string[] = [];
    const woken: string[] = [];
    const policy = {
      brains: [{ match: 'gpt', family: 'codex', billing: 'subscription' as const, pacedBy: 'own-window' as const }],
      unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
      heartbeatStaleMin: 15,
      assignable: [{ body: 'hand' as const, familyPrefix: null }],
    };
    const deps: DspDeps = {
      ...h.deps,
      readHands: () => currentHands,
      readCells: () => ({ version: '0.4.10', cells }),
      unclaim: (cell, seat) => {
        const c = cells.find(x => x.id === cell && x.owner?.toUpperCase() === seat.toUpperCase());
        if (!c) return false;
        delete (c as { owner?: string }).owner;
        unclaimed.push(`${cell}@${seat}`);
        return true;
      },
      wake: (seat) => { woken.push(seat); stalledSet.delete(seat.toUpperCase()); return 'wake typed'; },
      readCensus: () => buildWorkerCensus({
        hands: [
          ...stalled.map((seat, i) => ({
            seat,
            home: 'OP',
            state: (stalledSet.has(seat) ? 'working' : 'idle') as 'working' | 'idle',
            ...(stalledSet.has(seat) && i < 2 ? { cell: `HELD-${i + 1}` } : {}),
            model: 'gpt-6.1-terra',
            stalled: stalledSet.has(seat),
          })),
          ...working.map(seat => ({
            seat,
            home: 'OP',
            state: 'working' as const,
            cell: `WORK-CELL-${seat}`,
            model: 'gpt-6.1-terra',
          })),
        ],
        discovery: null,
        registry: [],
        policy,
        census: null,
        now: T0.getTime(),
      }),
    };
    const body = createBody({ stateRoot: h.root, card: h.card }, deps);
    const state = emptyAgentState();
    const obsCtx = { card: h.card, state, now: T0, recall: null, level: 'L1' as const };
    const obs1 = await withPolicies(h.card.policies, () => Promise.resolve(body.observe(obsCtx))) as {
      elan?: { kpis?: Array<{ name: string; reading: { kind: string; value?: number } }>; organChoices?: Array<{ action: string; target: string }> };
    };
    const kpiBefore = obs1.elan?.kpis?.find(k => k.name === 'working_hands_ratio')?.reading;
    expect(kpiBefore).toEqual({ kind: 'value', value: 0.5 });
    const recoverChoices = obs1.elan?.organChoices?.filter(c => c.action === 'recover-stalled-hand') ?? [];
    expect(recoverChoices.map(c => c.target).sort()).toEqual([
      'HAND-POOL@STALL-3', 'HAND-POOL@STALL-4', 'HAND-POOL@STALL-5', 'HAND-POOL@STALL-6',
      'HELD-1@STALL-1', 'HELD-2@STALL-2',
    ]);
    const tick = await tickAgent(h.card, body, h.ports, T0);
    expect(tick.acted.filter(a => a.startsWith('recover-stalled-hand:'))).toHaveLength(6);
    expect(unclaimed.sort()).toEqual(['HELD-1@STALL-1', 'HELD-2@STALL-2']);
    expect(woken.sort()).toEqual(stalled);
    expect(stalledSet.size).toBe(0);
    currentHands = currentHands.map(x => stalled.includes(x.seat) ? { seat: x.seat, state: 'idle', since: T0.getTime() } : x);
    const obs2 = await withPolicies(h.card.policies, () => Promise.resolve(body.observe({ ...obsCtx, now: new Date(T0.getTime() + 60_000) }))) as {
      elan?: { kpis?: Array<{ name: string; reading: { kind: string; value?: number } }> };
    };
    expect(obs2.elan?.kpis?.find(k => k.name === 'working_hands_ratio')?.reading).toEqual({ kind: 'value', value: 0.75 });
  });
});

describe('ELAN-GAP-DSP-DA7ED0B044989470 recover-stopped-hand', () => {
  test('offers recover-stopped-hand for the blocked hand, not for empty seats without a pane, and clears breach after recovery', async () => {
    const h = harness(7);
    const stalled = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05', 'HAND-07'];
    const stoppedSet = new Set<string>([...stalled, 'HAND-06']);
    let hands: Hand[] = [
      ...stalled.map(seat => ({ seat, state: 'no-pane' as const })),
      { seat: 'HAND-06', state: 'working' as const, cell: 'CELL-BLOCKED' },
    ];
    const cells: Cell[] = [
      { id: 'CELL-BLOCKED', title: 'Blocked cell', status: 'yellow', priority: 'P0', owner: 'HAND-06', paths: [] },
      { id: 'CELL-READY-1', title: 'Ready cell 1', status: 'yellow', priority: 'P0', paths: [] },
    ];
    const unclaimed: string[] = [];
    const woken: string[] = [];
    const deps: DspDeps = {
      ...h.deps,
      readHands: () => hands,
      readCells: () => ({ version: '0.4.10', cells }),
      readStuck: () => stoppedSet.has('HAND-06') ? {
        line: '막힌 손 1(최장 HAND-06 62m)',
        fuel: [],
        tally: { count: 1, oldest: { seat: 'HAND-06', owner: 'OP', ageMs: 62 * 60_000, sources: ['hand'], why: 'blocked 62m' },
          owners: [['OP', 1]], unobserved: [], hands: [{ seat: 'HAND-06', owner: 'OP', ageMs: 62 * 60_000, sources: ['hand'], why: 'blocked 62m' }] },
      } : { line: '막힌 손 0', fuel: [], tally: { count: 0, oldest: null, owners: [], unobserved: [], hands: [] } },
      unclaim: (cell, seat) => {
        const c = cells.find(x => x.id === cell && x.owner === seat);
        if (!c) return false;
        delete (c as { owner?: string }).owner;
        unclaimed.push(`${cell}@${seat}`);
        return true;
      },
      wake: (seat) => { stoppedSet.delete(seat.toUpperCase()); woken.push(seat.toUpperCase()); return 'woke'; },
    };
    const body = createBody({ stateRoot: h.root, card: h.card }, deps);
    const obs1 = await withPolicies(h.card.policies, () => Promise.resolve(body.observe({ card: h.card, state: emptyAgentState(), now: T0, recall: null, level: 'L1' }))) as {
      kpi: number | null;
      elan?: { organChoices?: Array<{ action: string; target: string }> };
    };
    expect(obs1.kpi).toBe(1);
    const choices = obs1.elan?.organChoices?.filter(c => c.action === 'recover-stopped-hand') ?? [];
    expect(choices.map(c => c.target)).toEqual(['CELL-BLOCKED@HAND-06']);

    const t1 = await tickAgent(h.card, body, h.ports, T0);
    expect(t1.acted.filter(a => a.startsWith('recover-stopped-hand:'))).toHaveLength(1);
    expect(unclaimed).toEqual(['CELL-BLOCKED@HAND-06']);
    expect(woken).toEqual(['HAND-06']);

    hands = woken.map(seat => ({ seat, state: 'idle' as const, since: T0.getTime() }));
    const t2 = await tickAgent(h.card, body, h.ports, new Date(T0.getTime() + 60_000));
    expect(t2.acted.some(a => a.startsWith('assign:'))).toBe(true);
    // Once woken hands claim their assigned cells, the next observe drops demand to 0
    for (const c of cells) (c as { owner?: string }).owner ??= woken[0];
    hands = woken.map(seat => ({ seat, state: 'working' as const }));
    const t3 = await tickAgent(h.card, body, h.ports, new Date(T0.getTime() + 120_000));
    expect(t3.kpi).toBe(0);
    rmSync(h.root, { recursive: true, force: true });
  });

  test('respects unhealthy keep-waiting decisions and unhealthy_lease_release_min gate', async () => {
    const h = harness(10);
    const unclaimed: string[] = [];
    const cells: Cell[] = [
      { id: 'CELL-KEEP', title: 'Keep waiting cell', status: 'yellow', priority: 'P0', owner: 'HAND-KEEP', paths: [] },
      { id: 'CELL-YOUNG', title: 'Young blocked cell', status: 'yellow', priority: 'P0', owner: 'HAND-YOUNG', paths: [] },
      { id: 'CELL-READY', title: 'Ready cell', status: 'yellow', priority: 'P0', paths: [] },
    ];
    const hands: Hand[] = [
      { seat: 'HAND-KEEP', state: 'working', cell: 'CELL-KEEP', since: T0.getTime() - 25 * 60_000 },
      { seat: 'HAND-YOUNG', state: 'working', cell: 'CELL-YOUNG', since: T0.getTime() - 10 * 60_000 },
    ];
    const deps: DspDeps = {
      ...h.deps,
      readHands: () => hands,
      readCells: () => ({ version: '0.4.11', cells }),
      readStuck: () => ({
        line: '막힌 손 2',
        fuel: [],
        tally: {
          count: 2,
          oldest: { seat: 'HAND-KEEP', owner: 'OP', ageMs: 25 * 60_000, sources: ['status'], why: 'waiting review' },
          owners: [['OP', 2]],
          unobserved: [],
          hands: [
            { seat: 'HAND-KEEP', owner: 'OP', ageMs: 25 * 60_000, sources: ['status'], why: 'waiting review' },
            { seat: 'HAND-YOUNG', owner: 'OP', ageMs: 10 * 60_000, sources: ['hand'], why: 'blocked 10m' },
          ],
        },
      }),
      decide: async (input) => ({ site: input.site, choice: 'keep-waiting', path: 'jev', confidence: 0.9, why: 'review in flight', fenced: [] }),
      unclaim: (cell, seat) => { unclaimed.push(`${cell}@${seat}`); return true; },
    };
    const body = createBody({ stateRoot: h.root, card: h.card }, deps);
    const t = await tickAgent(h.card, body, h.ports, T0);
    expect(t.acted.filter(a => a.startsWith('recover-stopped-hand:'))).toHaveLength(0);
    expect(unclaimed).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test('aligns observe() stoppedChoices with plan() and avoids cell collision with requeue-stalled-hand', async () => {
    const h = harness(11);
    const policy = {
      brains: [{ match: 'gpt', family: 'codex', billing: 'subscription' as const, pacedBy: 'own-window' as const }],
      unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
      heartbeatStaleMin: 15,
      assignable: [{ body: 'hand' as const, familyPrefix: null }],
    };
    const hands: Hand[] = [
      { seat: 'HAND-IDLE', state: 'idle', since: T0.getTime() - 10 * 60_000 },
      { seat: 'HAND-STUCK', state: 'working' },
      { seat: 'STALL-FREE', state: 'working' },
    ];
    const cells: Cell[] = [
      { id: 'READY-1', title: 'Ready 1', status: 'yellow', priority: 'P0', paths: [] },
      { id: 'READY-2', title: 'Ready 2', status: 'yellow', priority: 'P1', paths: [] },
      { id: 'READY-3', title: 'Ready 3', status: 'yellow', priority: 'P1', paths: [] },
    ];
    const hinted: Array<{ cell: string; seat: string }> = [];
    const deps: DspDeps = {
      ...h.deps,
      readHands: () => hands,
      readCells: () => ({ version: '0.4.11', cells }),
      hint: (cell, seat) => hinted.push({ cell, seat }),
      readStuck: () => ({
        line: '막힌 손 1', fuel: [],
        tally: {
          count: 1,
          oldest: { seat: 'HAND-STUCK', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'blocked 40m' },
          owners: [['OP', 1]], unobserved: [],
          hands: [{ seat: 'HAND-STUCK', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'blocked 40m' }],
        },
      }),
      readCensus: () => buildWorkerCensus({
        hands: [{ seat: 'STALL-FREE', home: 'OP', state: 'working', model: 'gpt-6.1-terra', stalled: true }],
        discovery: null,
        registry: [],
        policy,
        census: null,
        now: T0.getTime(),
      }),
    };
    const body = createBody({ stateRoot: h.root, card: h.card }, deps);
    const obs = await withPolicies(h.card.policies, () => Promise.resolve(body.observe({ card: h.card, state: emptyAgentState(), now: T0, recall: null, level: 'L1' }))) as {
      elan?: { organChoices?: Array<{ action: string; target: string }> };
    };
    const requeue = obs.elan?.organChoices?.filter(c => c.action === 'requeue-stalled-hand') ?? [];
    const stopped = obs.elan?.organChoices?.filter(c => c.action === 'recover-stopped-hand') ?? [];
    expect(requeue.map(c => c.target)).toEqual(['READY-1@STALL-FREE']);
    expect(stopped.map(c => c.target)).toEqual(['READY-2@HAND-STUCK']);
    const t = await tickAgent(h.card, body, h.ports, T0);
    expect(t.acted).toContain('requeue-stalled-hand:READY-1@STALL-FREE');
    expect(t.acted).toContain('recover-stopped-hand:READY-2@HAND-STUCK');
    expect(hinted.slice(0, 2)).toEqual([
      { cell: 'READY-1', seat: 'STALL-FREE' },
      { cell: 'READY-2', seat: 'HAND-STUCK' },
    ]);
    rmSync(h.root, { recursive: true, force: true });
  });

  test('excludes judge and quarantined hands from stalled/stopped recovery and skips speculative hints on failed wake', async () => {
    const h = harness(12);
    const policy = {
      brains: [{ match: 'gpt', family: 'codex', billing: 'subscription' as const, pacedBy: 'own-window' as const }],
      unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const },
      heartbeatStaleMin: 15,
      assignable: [{ body: 'hand' as const, familyPrefix: null }],
    };
    const hinted: Array<{ cell: string; seat: string }> = [];
    const hands: Hand[] = [
      { seat: 'JUD-B', state: 'no-pane', judge: true },
      { seat: 'HAND-STALL-ALIVE', state: 'working' },
    ];
    const cells: Cell[] = [
      { id: 'READY-SAFE', title: 'Ready safe', status: 'yellow', priority: 'P0', paths: [] },
    ];
    const deps: DspDeps = {
      ...h.deps,
      readHands: () => hands,
      readCells: () => ({ version: '0.4.11', cells }),
      hint: (cell, seat) => hinted.push({ cell, seat }),
      readQuarantined: () => new Set(['HAND-ZOMBIE']),
      readStalledHands: () => ['JUD-B', 'JUDGE-1', 'HAND-ZOMBIE', 'HAND-STALL-ALIVE'],
      readCensus: () => buildWorkerCensus({
        hands: [
          { seat: 'JUD-B', home: 'JUD', state: 'working', model: 'gpt-6.1-terra', stalled: true },
          { seat: 'HAND-ZOMBIE', home: 'OP', state: 'working', model: 'gpt-6.1-terra', stalled: true },
          { seat: 'HAND-STALL-ALIVE', home: 'OP', state: 'working', model: 'gpt-6.1-terra', stalled: true },
        ],
        discovery: null,
        registry: [],
        policy,
        census: null,
        now: T0.getTime(),
      }),
      wake: () => 'wake failed (no-pane)',
    };
    const body = createBody({ stateRoot: h.root, card: h.card }, deps);
    const obs = await withPolicies(h.card.policies, () => Promise.resolve(body.observe({ card: h.card, state: emptyAgentState(), now: T0, recall: null, level: 'L1' }))) as {
      elan?: { organChoices?: Array<{ action: string; target: string }> };
    };
    const targets = (obs.elan?.organChoices ?? []).map(c => c.target);
    expect(targets.some(t => t.includes('JUD-B') || t.includes('JUDGE-1') || t.includes('HAND-ZOMBIE'))).toBe(false);
    // Test no-pane hint guard when wake fails on a stopped/stalled hand
    const h2 = harness(13);
    const hinted2: string[] = [];
    const body2 = createBody({ stateRoot: h2.root, card: h2.card }, {
      ...h2.deps,
      readHands: () => [{ seat: 'HAND-NO-WAKE', state: 'working' }],
      readCells: () => ({ version: '0.4.11', cells: [{ id: 'READY-NO-HOLD', title: 'Ready', status: 'yellow', priority: 'P0', paths: [] }] }),
      readStuck: () => ({
        line: '막힌 손 1', fuel: [],
        tally: { count: 1, oldest: { seat: 'HAND-NO-WAKE', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'no pane' },
          owners: [['OP', 1]], unobserved: [], hands: [{ seat: 'HAND-NO-WAKE', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'no pane' }] },
      }),
      hint: cell => hinted2.push(cell),
      wake: () => 'wake failed (pane missing)',
    });
    const t2 = await tickAgent(h2.card, body2, h2.ports, T0);
    expect(t2.failed).toContain('recover-stopped-hand:READY-NO-HOLD@HAND-NO-WAKE');
    expect(h2.memory.cases(200).some(row => row.kind === 'act-failed' && row.why.includes('wake failed'))).toBe(true);
    expect(t2.acted).not.toContain('recover-stopped-hand:READY-NO-HOLD@HAND-NO-WAKE');
    expect(hinted2).toEqual([]);
    rmSync(h.root, { recursive: true, force: true });
    rmSync(h2.root, { recursive: true, force: true });
  });
});

test('slow observation leaves dispatch time and preserves the first measured breach', async () => {
  expect(await observeDspEdge(1)).toEqual({
    partial: [true, true, false, false],
    confirmed: [null, null, false, false],
    wakeCalls: [2000, 2000, 4000, 4000], // two observation-limited wakes and two fast wakes
    breaches: 1,
    heartbeat: true,
  });
});

// DSP-ANSWER-ASKING-HANDS (12-16 20:20 · doctor «claim_requests_unanswered=7»): hands that pulled `eln work next` → empty were
// «stopped (no-pane)» / «blocked» to DSP — recover mail + failed wake each tick, never the hint a coordinator cell needs.
describe('DSP-ANSWER-ASKING-HANDS', () => {
  const at = (min: number) => new Date(T0.getTime() - min * 60_000).toISOString();
  test('asking = the latest work fact is a fresh empty pull', () => {
    const rows = [
      { type: 'work', seat: 'HAND-01', state: 'empty', ts: at(3) },
      { type: 'work', seat: 'hand-02', state: 'empty', ts: at(9) }, { type: 'work', seat: 'HAND-02', state: 'claimed', ts: at(4) },
      { type: 'work', seat: 'HAND-03', state: 'empty', ts: at(40) },
      { type: 'mail', seat: 'HAND-04', state: 'empty', ts: at(1) },
      { type: 'work', seat: 'HAND-05', state: 'claimed', ts: at(20) }, { type: 'work', seat: 'HAND-05', state: 'empty', ts: at(2) },
    ];
    expect([...askingSeatsFromFacts(rows, T0.getTime(), 15)].sort()).toEqual(['HAND-01', 'HAND-05']);
  });
  test('an asking no-pane hand without a cell reads idle; holders, judges and the unasked stay', () => {
    const hands: Hand[] = [
      { seat: 'HAND-01', state: 'no-pane', unobserved: true }, { seat: 'HAND-02', state: 'no-pane', cell: 'X' },
      { seat: 'JUD-1', state: 'no-pane', judge: true }, { seat: 'HAND-09', state: 'no-pane' },
    ];
    const out = answerAskingHands(hands, new Set(['HAND-01', 'HAND-02', 'JUD-1']))!;
    expect(out.map(h => `${h.seat}:${h.state}`)).toEqual(['HAND-01:idle', 'HAND-02:no-pane', 'JUD-1:no-pane', 'HAND-09:no-pane']);
    expect(answerAskingHands(null, new Set(['HAND-01']))).toBeNull();
  });
  test('real fed-state reader feeds a blocked-screen asking hand into pairing, not recovery', async () => {
    const h = harness(23);
    try {
      const path = fedStatePath(h.root);
      expect(recordFact({ type: 'work', source: 'work-next', seat: 'HAND-01', state: 'empty', ts: new Date(T0.getTime() - 60_000).toISOString() }, path)).toBe(true);
      expect(recordFact({ type: 'work', source: 'work-next', seat: 'HAND-02', state: 'empty', ts: new Date(T0.getTime() - 16 * 60_000).toISOString() }, path)).toBe(true);
      const readAskingSeats = liveDeps(h.root, h.card).readAskingSeats!;
      expect([...readAskingSeats(T0, 15)!]).toEqual(['HAND-01']);
      const hinted: string[] = [];
      const stuck = (seat: string) => ({ seat, owner: 'OP', ageMs: 10 * 60_000, sources: ['block'] as const, why: 'blocked screen' });
      const deps: DspDeps = {
        ...h.deps, readAskingSeats,
        readHands: () => [{ seat: 'HAND-01', state: 'idle' }, { seat: 'HAND-02', state: 'no-pane' }],
        readCells: () => ({ version: '0.4.17', cells: [{ id: 'READY', title: 'ready', status: 'yellow', priority: 'P0', owner: 'OP', coordinatorHeld: true, paths: [] }] }),
        readStuck: () => ({ line: 'blocked', fuel: [], tally: { count: 2, oldest: stuck('HAND-01'), owners: [['OP', 2]], unobserved: [], hands: [stuck('HAND-01'), stuck('HAND-02')] } }),
        hint: (_cell, seat) => { hinted.push(seat); },
      };
      const result = await tickAgent(h.card, createBody({ stateRoot: h.root, card: h.card }, deps), h.ports, T0);
      expect(hinted).toEqual(['HAND-01']);
      expect(result.acted.some(a => a.startsWith('recover-stopped-hand:') && a.includes('HAND-01'))).toBe(false);
      expect(result.acted.some(a => a.startsWith('recover-stopped-hand:') && a.includes('HAND-02'))).toBe(false); // no pane and no cell: nobody to recover
    } finally { rmSync(h.root, { recursive: true, force: true }); }
  });
  test('scene: asking hands get the coordinator cell hint instead of recover-stopped-hand (No shadow mode)', async () => {
    const h = harness(21);
    const hinted: Array<{ cell: string; seat: string }> = [];
    const coord = { id: 'COORD-READY', title: 'coordinator board cell', status: 'yellow', priority: 'P0', owner: 'OP', coordinatorHeld: true, paths: [] };
    const base: DspDeps = {
      ...h.deps,
      readHands: () => [{ seat: 'HAND-01', state: 'no-pane' }, { seat: 'HAND-08', state: 'no-pane', since: T0.getTime() - 30 * 60_000 }],
      readCells: () => ({ version: '0.4.17', cells: [coord, { ...coord, id: 'COORD-READY-2' }] }),
      readStuck: () => ({
        line: '막힌 손 1', fuel: [],
        tally: { count: 1, oldest: { seat: 'HAND-08', owner: 'OP', ageMs: 10 * 60_000, sources: ['block'], why: 'block' },
          owners: [['OP', 1]], unobserved: [], hands: [{ seat: 'HAND-08', owner: 'OP', ageMs: 10 * 60_000, sources: ['block'], why: 'block' }] },
      }),
      hint: (cell, seat) => hinted.push({ cell, seat }),
      wake: () => 'wake failed (pane missing)',
    };
    // before: no asking reading → two empty seats without a pane, so nothing is recovered or hinted
    const before = await tickAgent(h.card, createBody({ stateRoot: h.root, card: h.card }, base), h.ports, T0);
    expect(before.acted.some(a => a.startsWith('recover-stopped-hand:'))).toBe(false);
    expect(hinted).toEqual([]);
    // after: both pulled `work next` → empty minutes ago → idle → assign hints (the door honours a hint on a coordinator cell)
    const h2 = harness(22);
    const after = await tickAgent(h2.card, createBody({ stateRoot: h2.root, card: h2.card }, { ...base, readAskingSeats: () => new Set(['HAND-01', 'HAND-08']) }), h2.ports, T0);
    expect(after.acted.some(a => a.startsWith('recover-stopped-hand:'))).toBe(false);
    expect(hinted.map(x => x.seat).sort()).toEqual(['HAND-01', 'HAND-08']);
    rmSync(h.root, { recursive: true, force: true });
    rmSync(h2.root, { recursive: true, force: true });
  });
});

// DIGEST-REF (#47333 r1 should 2): ports.post answers `digest:<row>` when the store parked/held the card (no mail row). Number('digest:41')
// = NaN used to reach wakeRecipient / wakeClaimedHand, and the readback asked for «mail:digest:41» to be seen. Only a numeric id wakes.
describe('DIGEST-REF: a parked card wakes nobody · no mail-seen readback', () => {
  test("post → 'digest:41' · wake NaN 0 · readback 0 · line names the parked ref · a numeric id still wakes with readback", async () => {
    for (const answer of ['digest:41', 777] as const) {
      const h = harness(1);
      const woken: Array<number> = [];
      const deps: DspDeps = { ...h.deps, post: () => answer, wake: (_s, _c, id) => { woken.push(id); return 'wake typed'; } };
      const body = createBody({ stateRoot: h.root, card: h.card }, deps);
      const ports: AgentPorts = { ...h.ports, incidents: { stateRoot: h.root, policy: loadIncidentPolicy().policy! } };
      const r = await tickAgent(h.card, body, ports, T0);
      const assigns = r.acted.filter(a => a.startsWith('assign:'));
      expect(assigns.length).toBe(Math.min(h.nIdle, h.nReady, 7));
      const rbs = readReadbacks(h.root).filter(x => x.action === 'mail-seen');
      if (answer === 'digest:41') {
        expect(woken).toEqual([]);
        expect(rbs).toEqual([]);
        const lines = h.memory.cases(200).filter(c => c.kind === 'act').map(c => c.why);
        expect(lines.every(l => l.includes('우편 digest:41') && l.includes('mail parked (digest:41) · no wake') && !l.includes('#digest'))).toBe(true);
      } else {
        expect(woken).toEqual(assigns.map(() => 777));
        expect(woken.some(Number.isNaN)).toBe(false);
        expect(rbs.map(x => x.ref)).toEqual(assigns.map(() => 'mail:777'));
      }
      rmSync(h.root, { recursive: true, force: true });
    }
  });
  test("r1b should 1 — recover-stopped-hand: post → 'digest:41' 이면 wakeOk=false · 힌트 0 · 줄에 parked · no wake (숫자 id 면 깨우고 힌트 1)", async () => {
    for (const answer of ['digest:41', 778] as const) {
      const h = harness(14);
      const hinted: string[] = []; const woken: number[] = [];
      const body = createBody({ stateRoot: h.root, card: h.card }, {
        ...h.deps,
        readHands: () => [{ seat: 'HAND-PARKED', state: 'working' }],
        readCells: () => ({ version: '0.4.11', cells: [{ id: 'READY-P', title: 'Ready', status: 'yellow', priority: 'P0', paths: [] }] }),
        readStuck: () => ({
          line: '막힌 손 1', fuel: [],
          tally: { count: 1, oldest: { seat: 'HAND-PARKED', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'blocked 40m' },
            owners: [['OP', 1]], unobserved: [], hands: [{ seat: 'HAND-PARKED', owner: 'OP', ageMs: 40 * 60_000, sources: ['hand'], why: 'blocked 40m' }] },
        }),
        hint: cell => hinted.push(cell),
        post: () => answer,
        wake: (_s, _c, id) => { woken.push(id); return 'woke'; },
      });
      const t = await tickAgent(h.card, body, h.ports, T0);
      expect(answer === 'digest:41' ? t.failed.some(s => s.includes('HAND-PARKED')) : t.acted.includes('recover-stopped-hand:READY-P@HAND-PARKED')).toBe(true);
      const line = h.memory.cases(200).filter(c => (c.kind === 'act' || c.kind === 'act-failed') && c.subject.startsWith('recover-stopped-hand')).map(c => c.why).join('\n');
      if (answer === 'digest:41') {
        expect([woken, hinted]).toEqual([[], []]);
        expect(line).toContain('mail parked (digest:41) · no wake');
        expect(line).not.toContain('READY-P 힌트');
      } else {
        expect([woken, hinted]).toEqual([[778], ['READY-P']]);
        expect(line).toContain('READY-P 힌트');
      }
      rmSync(h.root, { recursive: true, force: true });
    }
  });
});

describe('ELAN-GAP-DSP-7AB148265DE4DD46 board-owned stalled assignment reclaim', () => {
  test('reclaims board-owned cell via recover-stopped-hand when hand pool omits cell and age >= release_min, and skips < release_min', async () => {
    for (const ageMin of [20, 54] as const) {
      const h = harness(15);
      const cells = [{ id: 'CELL-STALLED', title: 'Stalled', status: 'yellow' as const, priority: 'P0' as const, owner: 'HAND-100', paths: [] }];
      const unclaimed: string[] = [];
      const body = createBody({ stateRoot: h.root, card: h.card }, {
        ...h.deps,
        readHands: () => [{ seat: 'HAND-100', state: 'working' }],
        readCells: () => ({ version: '0.4.24', cells }),
        readStuck: () => ({
          line: `막힌 손 1 · 최장 HAND-100 ${ageMin}분`, fuel: [],
          tally: {
            count: 1,
            oldest: { seat: 'HAND-100', owner: 'OP', ageMs: ageMin * 60_000, sources: ['hand'], why: `blocked ${ageMin}m` },
            owners: [['OP', 1]], unobserved: [],
            hands: [{ seat: 'HAND-100', owner: 'OP', ageMs: ageMin * 60_000, sources: ['hand'], why: `blocked ${ageMin}m` }],
          },
        }),
        unclaim: (cell, seat) => { unclaimed.push(`${cell}@${seat}`); return true; },
      });
      const obs = await withPolicies(h.card.policies, async () => body.observe({ card: h.card, state: emptyAgentState(), now: T0, recall: null, level: 'L1' })) as {
        elan?: { organChoices?: Array<{ action: string; target: string }> };
      };
      const t = await tickAgent(h.card, body, h.ports, T0);
      if (ageMin === 54) {
        expect(obs.elan?.organChoices?.some(c => c.action === 'recover-stopped-hand' && c.target === 'CELL-STALLED@HAND-100')).toBe(true);
        expect(t.acted).toContain('recover-stopped-hand:CELL-STALLED@HAND-100');
        expect(unclaimed).toEqual(['CELL-STALLED@HAND-100']);
      } else {
        expect(obs.elan?.organChoices?.some(c => c.action === 'recover-stopped-hand')).toBe(false);
        expect(unclaimed).toEqual([]);
      }
      rmSync(h.root, { recursive: true, force: true });
    }
  });
});
