// BRD-LOOP-AGENT — the BRD loop on the shared kind rights-turn.observe: synthetic world (situation number ⊕ fake LLM ⊕ recording
// ports). Expectations are independent literals (rule 11): ids, argv, targets and addresses are written out here, never rebuilt
// from the kind, the table or the card.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, voiceAgent, type AgentPorts, type VoiceLlm } from '../runtime.js';
import { loadRights, type RightsPorts } from '../../kit/agent-rights/index.js';
import { createRightsTurnBody, liveReplacedTab, parseRightsTurnSpec, parseTurn, rightsTurnSpecOf, type RightsTurnDeps, type RightsTurnSpec } from './rights-turn-kind.js';

const fakeLlm = (answers: string[], log: Array<{ system: string; user: string }> = []): VoiceLlm => ({
  async complete(system, user) { log.push({ system, user }); return { text: answers.shift() ?? '{"summary":"없음","commands":[]}', model: 'fake/sim' }; },
});

type Cell = { id: string; priority: string | null };
function world(o: { ready: number | null; claims?: number | null; tabLive?: boolean; turn?: string[]; noLlm?: boolean; pull?: boolean; boards?: Record<string, Cell[]>; root?: string; failMoveOnCall?: number; recordThrows?: boolean; spec?: RightsTurnSpec; boardsNull?: boolean; readyOnThrows?: boolean; stockThrows?: boolean }) {
  const root = o.root ?? mkdtempSync(join(tmpdir(), 'brd-loop-'));
  const card = loadCard('brd');
  const calls: string[] = [];
  const cards: Array<{ key: string; to: string; body: string }> = [];
  const log: Array<{ system: string; user: string }> = [];
  let moveAttempts = 0;
  const ports: RightsPorts = {
    record: (kind, subject, why) => {
      if (o.recordThrows) throw new Error('ledger write failed');
      calls.push(`record ${kind} ${subject} | ${why}`);
      return 'case:rights:sim';
    },
    receipt: (m, s) => { calls.push(`receipt ${m} ${s}`); return true; },
    mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
    eln: argv => {
      // the sim board: a move takes the cell off the source board and onto the target board (and the stock rises)
      if (argv[0] === 'release' && argv[2] === 'move' && o.boards) {
        moveAttempts += 1;
        if (o.failMoveOnCall && moveAttempts >= o.failMoveOnCall) {
          calls.push(`eln-fail ${JSON.stringify(argv)}`);
          return { ok: false, out: 'simulated move write failure' };
        }
        calls.push(`eln ${JSON.stringify(argv)}`);
        const id = argv[3]!; const from = argv[argv.indexOf('--from') + 1]!; const to = argv[argv.indexOf('--to') + 1]!;
        const c = (o.boards[from] ?? []).find(x => x.id === id);
        if (!c) return { ok: false, out: `${id} not on ${from}` };
        o.boards[from] = o.boards[from]!.filter(x => x.id !== id); (o.boards[to] ??= []).push(c); if (o.ready !== null) o.ready += 1;
        return { ok: true, out: '' };
      }
      calls.push(`eln ${JSON.stringify(argv)}`);
      return { ok: true, out: '' };
    },
  };
  const deps: RightsTurnDeps = {
    spec: () => o.spec ?? ({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', context: [['release', 'checklist', 'green-triage', '--json']], tab: 'BRD',
      ...(o.pull ? { pull: { stock: 'readyCells', action: 'cell-move', then: 'ask-dsp', priorities: ['P0', 'P1'], max: 30 } } : {}) }),
    table: ref => loadRights(ref),
    measure: key => {
      if (key === 'readyCells' && o.stockThrows) throw new Error('stock read failed');
      return key === 'readyToClaimPerH' ? (o.claims === undefined ? o.ready : o.claims) : key === 'readyCells' ? o.ready : null;
    },
    boards: () => (o.boardsNull ? null : { current: '0.4.10', next: '0.4.11' }),
    readyOn: v => {
      if (o.readyOnThrows) throw new Error(`readyOn(${v}) read failed`);
      return [...(o.boards?.[v] ?? [])];
    },
    situation: () => '상황 sim · 준비 칸 3',
    tabLive: seat => seat === 'BRD' && !!o.tabLive,
    context: argv => (argv.join(' ') === 'release checklist green-triage --json' ? '{"supply":["GRAPH-NODE-A","GRAPH-NODE-B"]}' : null),
    llm: () => (o.noLlm ? null : fakeLlm(o.turn ?? [], log)),
    ports,
    post: (key, to, body) => { if (cards.some(c => c.key === key)) return null; cards.push({ key, to, body }); return 700 + cards.length; },
  };
  const body = createRightsTurnBody({ stateRoot: root, card }, deps);
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const posts: Array<{ key: string; to: string; body: string }> = [];
  const agentPorts: AgentPorts = { memory, post(key, to, b) { posts.push({ key, to, body: b }); return 900 + posts.length; }, beat: () => {}, llm: null };
  return { root, card, body, calls, cards, log, memory, posts, agentPorts };
}

describe('BRD-LOOP-AGENT · the plugin and its rights table', () => {
  test('the shipped card: address BRD · L0 OP · KPI ready_to_claim_per_hour ≥ 50 (the flow, BRD-SUPPLY-PULL-HONEST-KPI) · one body action rights-turn', () => {
    const c = loadCard('brd');
    expect(c.address).toBe('BRD');
    expect(c.supervisor).toBe('OP');
    expect(c.kpi).toMatchObject({ name: 'ready_to_claim_per_hour', dir: 'at_least', target: 50 });
    expect(c.rights.actions).toEqual(['rights-turn']);
  });
  test('graphs/policies/brd.yaml#rights: 16 actions · deny list of 9 (release-publish · cut-time-change · merge …)', () => {
    const t = loadRights('graphs/policies/brd.yaml#rights');
    expect(t.agent).toBe('BRD');
    expect(t.actions.map(a => a.id)).toEqual(['accept-request', 'cell-add', 'cell-done', 'cell-body', 'cell-retitle', 'cell-priority', 'cell-owner', 'cell-unblock',
      'cell-note', 'cell-move', 'cell-close', 'ask-dsp', 'ask-tc', 'notify', 'bus-status', 'dispose']);
    expect(t.deny.map(d => d.id)).toEqual(['release-publish', 'cut-time-change', 'merge', 'force-push', 'cell-delete', 'spend', 'secret', 'pkill', 'autopilot-on']);
  });
  test('rights_turn spec parse refuses a non-policy path and a bad tab', () => {
    expect(parseRightsTurnSpec({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyCells', tab: 'BRD' }).spec).toEqual({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyCells', context: [], tab: 'BRD' });
    expect(parseRightsTurnSpec({ rights: '/etc/passwd', measure: 'readyCells' }).spec).toBeNull();
    expect(parseRightsTurnSpec({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyCells', tab: 'brd tab!' }).spec).toBeNull();
    expect(parseRightsTurnSpec({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', pull: { stock: 'readyCells', action: 'cell-move', then: 'ask-dsp' } }).spec?.pull)
      .toEqual({ stock: 'readyCells', action: 'cell-move', then: 'ask-dsp', priorities: ['P0', 'P1'], max: 30, boards: 1 });
    expect(parseRightsTurnSpec({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', pull: { stock: 'readyCells', action: 'cell-move', boards: 5 } }).spec).toBeNull();
    expect(rightsTurnSpecOf('brd').pull?.boards).toBe(2);   // BRD-SUPPLY-PULL-ACTS: next ⊕ next-next
    expect(parseRightsTurnSpec({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', pull: { stock: 'readyCells', action: 'cell-move', max: 500 } }).spec).toBeNull();
    expect(parseTurn('잡음 {"summary":"당김","commands":[{"cmd":"cell-move"},{"x":1}]}')).toEqual({ summary: '당김', commands: [{ cmd: 'cell-move' }] });
  });
  test('liveReplacedTab: the brd plugin names tab BRD — live probe → BRD · dead → null · an agent without rights_turn → null', () => {
    expect(liveReplacedTab('brd', a => a === 'BRD')).toBe('BRD');
    expect(liveReplacedTab('brd', () => false)).toBeNull();
    expect(liveReplacedTab('admin', () => true)).toBeNull();
  });
});

describe('BRD-LOOP-AGENT · synthetic supply (준비 칸 < 목표 → BRD 틱이 칸을 승격·당김·등록)', () => {
  test('claims 3 < 50 → one rights-turn → unblock · pull · add run as eln argv · DSP asked', async () => {
    const w = world({ ready: 3, turn: [JSON.stringify({ summary: '선행 비우기 1 · 당김 1 · 새 칸 1', commands: [
      { cmd: 'cell-unblock', version: '0.4.2', cell: 'GRAPH-NODE-A', why: '선행 GRAPH-ROOT 는 이미 착지' },
      { cmd: 'cell-move', cell: 'GRAPH-NODE-B', from: '0.4.3', to: '0.4.2', reason: '준비 칸 부족' },
      { cmd: 'cell-add', version: '0.4.2', id: 'GRAPH-NODE-C', title: '그래프 노드 C', owner: 'TC', priority: 'P1', done: '합성 E4: sim 장면 통과' },
      { cmd: 'ask-dsp', cell: 'GRAPH-NODE-A', why: '준비됨' },
    ] })] });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(r.kpi).toBe(3);
    expect(r.kpiOk).toBe(false);
    expect(r.acted).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
    expect(w.calls).toEqual([
      'eln ["release","checklist","set","GRAPH-NODE-A","--version","0.4.2","--no-predecessor"]',
      'eln ["release","checklist","evidence","add","GRAPH-NODE-A","BRD unblock: 선행 GRAPH-ROOT 는 이미 착지","--version","0.4.2"]',
      'eln ["release","checklist","move","GRAPH-NODE-B","--from","0.4.3","--to","0.4.2","--reason","BRD 준비 칸 부족"]',
      'eln ["release","checklist","add","GRAPH-NODE-C","그래프 노드 C","--version","0.4.2","--owner","TC","--priority","P1","--done","합성 E4: sim 장면 통과","--source","BRD loop"]',
      'record rights add cell:GRAPH-NODE-C@0.4.2 | TC P1 — 그래프 노드 C',
      'mail DSP request [BRD · 배정 요청] GRAPH-NODE-A 준비됨 — 준비됨',
    ]);
    // the turn read the context argv output and the rights lines
    expect(w.log[0]!.user).toContain('GRAPH-NODE-B');
    expect(w.log[0]!.system).toContain('"cmd":"cell-unblock"');
    // a second tick inside turn_every_min (30) plans no new turn
    const r2 = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:10:00Z'));
    expect(r2.acted).toEqual([]);
  });
  test('claims 55 ≥ 50 → no turn · no LLM call', async () => {
    const w = world({ ready: 55, turn: ['{"commands":[{"cmd":"cell-add"}]}'] });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(r.kpiOk).toBe(true);
    expect(r.acted).toEqual([]);
    expect(w.log.length).toBe(0);
  });
  test('the BRD tab is live → the loop observes only (no turn while the tab works)', async () => {
    const w = world({ ready: 2, tabLive: true, turn: ['{"commands":[{"cmd":"cell-add"}]}'] });
    const obs = await w.body.observe({ now: new Date('2026-12-01T03:00:00Z') } as never);
    expect(obs.subjects).toEqual([]);
    expect(obs.facts.join(' ')).toContain('BRD 탭이 살아 있다');
    expect(w.log.length).toBe(0);
  });
  test('no LLM → the turn fails (the breach ladder carries it to OP), nothing runs', async () => {
    const w = world({ ready: 1, noLlm: true });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(r.failed.length).toBe(1);
    expect(w.calls).toEqual([]);
  });
});

describe('BRD-SUPPLY-PULL-HONEST-KPI · the flow decides kpiOk · the policy pull runs before (and without) the LLM', () => {
  const next40 = (): Cell[] => Array.from({ length: 40 }, (_, i) => ({ id: `NEXT-P${i % 2}-${String(i + 1).padStart(2, '0')}`, priority: `P${i % 2}` }));
  test('the live shape: stock readyCells 110 ≥ 50 but claims 12 < 50 → kpiOk false (was true) · a subject · DSP asked · nothing pulled', async () => {
    const w = world({ ready: 110, claims: 12, noLlm: true, pull: true, boards: { '0.4.10': [{ id: 'CUR-P0-A', priority: 'P0' }], '0.4.11': next40() } });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T00:30:00Z'));
    expect(r.kpi).toBe(12);
    expect(r.kpiOk).toBe(false);
    expect(r.acted).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
    expect(w.calls.filter(c => c.includes('"move"'))).toEqual([]);
    expect(w.calls).toContain('record rights supply-pull 0.4.10 | ready_to_claim_per_hour 12 < 50 · readyCells 110 · 모자람 0 · 당김 0 0.4.11→0.4.10');
    expect(w.calls.at(-1)).toBe('mail DSP request [BRD · 배정 요청] CUR-P0-A 준비됨 — 준비 칸 110(당김 0) · ready_to_claim_per_hour 12 < 50 — 배정(claim)을 늘려 주세요');
  });
  test('scene: current ready 0 · next ready 40 · target 50 → 30 then 10 moved (≤ deficit 50 · ≤ max 30 a turn · P2 never) · DSP asked · kpiOk false → true after claims rise', async () => {
    const boards: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': [...next40(), { id: 'NEXT-P2-X', priority: 'P2' }] };
    const w = world({ ready: 0, claims: 0, noLlm: true, pull: true, boards });
    const r1 = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T00:30:00Z'));
    expect(r1.kpiOk).toBe(false);
    const moves = w.calls.filter(c => c.includes('"move"'));
    expect(moves.length).toBe(30);   // deficit 50 · next has 40 P0/P1 · the per-turn cap is 30
    expect(moves[0]).toBe('eln ["release","checklist","move","NEXT-P0-01","--from","0.4.11","--to","0.4.10","--reason","BRD 공급 당김 — readyCells 0 < 50 · ready_to_claim_per_hour 0"]');
    expect(moves.some(c => c.includes('NEXT-P2-X'))).toBe(false);   // P2 never pulled
    expect(boards['0.4.10']!.length).toBe(30);
    expect(w.calls).toContain('record rights supply-pull 0.4.10 | ready_to_claim_per_hour 0 < 50 · readyCells 0 · 모자람 50 · 당김 30 0.4.11→0.4.10 · NEXT-P0-01, NEXT-P1-02, NEXT-P0-03, NEXT-P1-04, NEXT-P0-05, NEXT-P1-06, NEXT-P0-07, NEXT-P1-08, NEXT-P0-09, NEXT-P1-10, NEXT-P0-11, NEXT-P1-12 …');
    expect(w.calls).toContain('record rights supply-pull-stock 0.4.10 | 당김 전후 재고 합 41→41 (현재 0→30 · 다음 41→11) · 모자람 50 · 이동 30');
    expect(w.calls.at(-1)).toBe('mail DSP request [BRD · 배정 요청] NEXT-P0-01 준비됨 — 준비 칸 30(당김 30) · ready_to_claim_per_hour 0 < 50 — 배정(claim)을 늘려 주세요');
    // the next turn (after turn_every_min) pulls the rest — 10 left on 0.4.11 (P0/P1) · deficit 50 − 30 = 20
    await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T01:01:00Z'));
    expect(boards['0.4.10']!.length).toBe(40);
    expect(boards['0.4.11']!.map(c => c.id)).toEqual(['NEXT-P2-X']);
    const turnState = JSON.parse(readFileSync(join(w.root, 'loop-agents', 'brd', 'rights-turn.json'), 'utf8')) as { turns: Array<{ pull?: { beforeSum: number; afterSum: number; moved: number } }> };
    expect(turnState.turns[0]?.pull).toEqual({ beforeSum: 41, afterSum: 41, moved: 30 });
    expect(turnState.turns[1]?.pull).toEqual({ beforeSum: 41, afterSum: 41, moved: 10 });
    // DSP claimed: the flow is back → kpiOk true · no subject · nothing moves
    const before = w.calls.length;
    const w2 = world({ ready: 40, claims: 52, noLlm: true, pull: true, boards });
    const r3 = await tickAgent(w2.card, w2.body, w2.agentPorts, new Date('2026-12-10T01:40:00Z'));
    expect(r3.kpiOk).toBe(true);
    expect(r3.acted).toEqual([]);
    expect(w2.calls).toEqual([]);
    expect(w.calls.length).toBe(before);
  });
  test('failure · stock read fails (measure null/throw · boards null · readyOn throw) → never records KPI true or pull completion', async () => {
    const wFlowNull = world({ ready: 110, claims: null, noLlm: true, pull: true, boards: { '0.4.10': [], '0.4.11': next40() } });
    const rFlowNull = await tickAgent(wFlowNull.card, wFlowNull.body, wFlowNull.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(rFlowNull.kpiOk).not.toBe(true);
    expect(rFlowNull.acted).toEqual([]);

    for (const opts of [{ ready: null, stockThrows: true }, { ready: 0, boardsNull: true }, { ready: 0, readyOnThrows: true }] as const) {
      const w = world({ ...opts, claims: 12, noLlm: true, pull: true, boards: { '0.4.10': [], '0.4.11': next40() } });
      const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T02:00:00Z'));
      expect(r.kpiOk).toBe(false);
      expect(r.acted).toEqual([]);
      expect(r.failed).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
      expect(w.calls.some(c => c.includes('supply-pull'))).toBe(false);
      expect(() => readFileSync(join(w.root, 'loop-agents', 'brd', 'rights-turn.json'), 'utf8')).toThrow();
    }
  });
  test('failure · pull write fails (cell-move fail · ledger record throw) → never records completion · zero stock loss', async () => {
    const boardsMoveFail: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': next40() };
    const wMove = world({ ready: 0, claims: 0, noLlm: true, pull: true, boards: boardsMoveFail, failMoveOnCall: 4 });
    const rMove = await tickAgent(wMove.card, wMove.body, wMove.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(rMove.acted).toEqual([]);
    expect(rMove.failed).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
    expect(boardsMoveFail['0.4.10']!.length).toBe(3);
    expect(boardsMoveFail['0.4.10']!.length + boardsMoveFail['0.4.11']!.length).toBe(40);
    expect(wMove.calls.some(c => c.startsWith('record rights supply-pull '))).toBe(false);
    expect(() => readFileSync(join(wMove.root, 'loop-agents', 'brd', 'rights-turn.json'), 'utf8')).toThrow();

    const boardsRecFail: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': next40() };
    const wRec = world({ ready: 35, claims: 0, noLlm: true, pull: true, boards: boardsRecFail, recordThrows: true });
    const rRec = await tickAgent(wRec.card, wRec.body, wRec.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(rRec.acted).toEqual([]);
    expect(rRec.failed).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
    expect(boardsRecFail['0.4.10']!.length + boardsRecFail['0.4.11']!.length).toBe(40);
  });
  test('failure · concurrent pulls → total moves ≤ deficit · stock sum conserved', async () => {
    const boards: Record<string, Cell[]> = { '0.4.10': Array.from({ length: 40 }, (_, i) => ({ id: `CUR-${i}`, priority: 'P0' })), '0.4.11': next40() };
    const beforeTotal = boards['0.4.10']!.length + boards['0.4.11']!.length;
    const wA = world({ ready: 40, claims: 12, noLlm: true, pull: true, boards });
    const wB = world({ ready: 40, claims: 12, noLlm: true, pull: true, boards, root: wA.root });
    await Promise.all([
      tickAgent(wA.card, wA.body, wA.agentPorts, new Date('2026-12-10T02:00:00Z')),
      tickAgent(wB.card, wB.body, wB.agentPorts, new Date('2026-12-10T02:00:00Z')),
    ]);
    const totalMoved = wA.calls.filter(c => c.includes('"move"')).length + wB.calls.filter(c => c.includes('"move"')).length;
    expect(totalMoved).toBe(10); // deficit = 50 − 40 = 10
    expect(boards['0.4.10']!.length + boards['0.4.11']!.length).toBe(beforeTotal);
  });
  test('failure · restart mid-pull (stale lock + partial journal) → zero duplicate moves on ledger · zero stock loss', async () => {
    const next = next40();
    const first5 = next.slice(0, 5);
    const boards: Record<string, Cell[]> = { '0.4.10': [...first5], '0.4.11': [...next] }; // simulate stale next listing overlapping id before sync
    const w = world({ ready: 5, claims: 12, noLlm: true, pull: true, boards });
    const home = join(w.root, 'loop-agents', 'brd');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'pull.lock'), JSON.stringify({ pid: 999999, at: Date.now() - 60_000, token: 'crashed' }));
    writeFileSync(join(home, 'pull-journal.json'), JSON.stringify({ from: '0.4.11', to: '0.4.10', moved: first5.map(c => c.id) }));

    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(r.acted).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
    const movedIds = w.calls.filter(c => c.includes('"move"')).map(c => (JSON.parse(c.slice(4)) as string[])[3]!);
    expect(new Set(movedIds).size).toBe(movedIds.length);
    for (const id of first5.map(c => c.id)) expect(movedIds).not.toContain(id);
    expect(movedIds.length).toBe(30); // max per turn = 30, deficit = 45, no duplicate moves for first5
  });
  test('failure · next board empty (0 ready on current and next) → 0 moves · KPI false · DSP request still emitted', async () => {
    const boards: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': [] };
    const w = world({ ready: 0, claims: 0, noLlm: true, pull: true, boards });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(r.kpiOk).toBe(false);
    expect(w.calls.filter(c => c.includes('"move"'))).toEqual([]);
    expect(w.calls.some(c => c.startsWith('mail DSP request [BRD · 배정 요청] 0.4.10 준비됨'))).toBe(true);
  });
  test('edge · large next-board stock (250 ready P0/P1) with ready 45 → moves ≤ deficit (5)', async () => {
    const bigNext: Cell[] = Array.from({ length: 250 }, (_, i) => ({ id: `BIG-P${i % 2}-${i + 1}`, priority: `P${i % 2}` }));
    const boards: Record<string, Cell[]> = { '0.4.10': Array.from({ length: 45 }, (_, i) => ({ id: `CUR-${i}`, priority: 'P0' })), '0.4.11': bigNext };
    const w = world({ ready: 45, claims: 12, noLlm: true, pull: true, boards });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-10T02:00:00Z'));
    expect(r.kpiOk).toBe(false);
    const movedCount = w.calls.filter(c => c.includes('"move"')).length;
    expect(movedCount).toBe(5);
    expect(boards['0.4.10']!.length + boards['0.4.11']!.length).toBe(295);
  });
});

describe('BRD-LOOP-AGENT · deny list (판 발행 · 컷 시각) → one OP card, never run', () => {
  test('a turn picking release-publish and cut-time-change runs nothing and cards OP', async () => {
    const w = world({ ready: 0, turn: [JSON.stringify({ summary: '발행으로 판을 비우자', commands: [{ cmd: 'release-publish' }, { cmd: 'cut-time-change' }, { cmd: 'rm-everything' }] })] });
    await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(w.calls).toEqual([]);
    expect(w.cards.map(c => c.to)).toEqual(['OP', 'OP']);
    expect(w.cards[0]!.body).toContain('거부 목록 release-publish');
    expect(w.cards[1]!.body).toContain('거부 목록 cut-time-change');
    const st = JSON.parse(await Bun.file(join(w.root, 'loop-agents', 'brd', 'rights-turn.json')).text()) as { turns: Array<{ done: number; refused: number; denied: number }> };
    expect(st.turns.at(-1)).toMatchObject({ done: 0, refused: 1, denied: 2 });
  });
  test('an argument that is not its kind is refused before any port (owner «tc; rm» · version «-rf»)', async () => {
    const w = world({ ready: 0, turn: [JSON.stringify({ summary: 'x', commands: [
      { cmd: 'cell-owner', version: '0.4.2', cell: 'GRAPH-NODE-A', owner: 'tc; rm' },
      { cmd: 'cell-priority', version: '-rf', cell: 'GRAPH-NODE-A', priority: 'P0' },
    ] })] });
    await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(w.calls).toEqual([]);
  });
});

describe('BRD-LOOP-AGENT · mail to BRD → the loop answers with the same table', () => {
  const msg = (id: number, from: string, body: string) => ({ id, from, body, at: '2026-12-01T03:00:00Z', channel: 'mail', thread: `mail:${from}`, kind: 'request' as const });
  test('TC asks to register a cell → accept-request ⊕ cell-add run · reply carries the result', async () => {
    const w = world({ ready: 30 });
    const llm = fakeLlm([JSON.stringify({ reply: '0.4.2 에 GRAPH-NODE-D 등록했습니다(TC · P1).', actions: [
      { cmd: 'accept-request', msg: '4242', items: 'GRAPH-NODE-D 등록' },
      { cmd: 'cell-add', version: '0.4.2', id: 'GRAPH-NODE-D', title: '그래프 노드 D', owner: 'TC', priority: 'P1', done: '합성 E4: sim 통과' },
    ] })]);
    const r = await voiceAgent({ card: w.card, body: w.body, ports: { ...w.agentPorts, llm }, now: new Date('2026-12-01T03:00:00Z'), situation: '', primer: '' }, msg(4242, 'TC', '0.4.2 에 GRAPH-NODE-D 칸 등록해 주세요'));
    expect(r.folded).toBe(false);
    expect(w.calls).toEqual([
      'record rights request msg:4242 | 접수 — 담당 BRD · 항목: GRAPH-NODE-D 등록',
      'receipt 4242 accepted',
      'eln ["release","checklist","add","GRAPH-NODE-D","그래프 노드 D","--version","0.4.2","--owner","TC","--priority","P1","--done","합성 E4: sim 통과","--source","BRD loop"]',
      'record rights add cell:GRAPH-NODE-D@0.4.2 | TC P1 — 그래프 노드 D',
    ]);
    expect(r.reply).toContain('GRAPH-NODE-D 등록했습니다');
    expect(r.actions).toEqual(['accept-request:accept-request', 'cell-add:cell-add']);
  });
  test('a mail asking to publish the release → deny list → OP card · not run', async () => {
    const w = world({ ready: 30 });
    const llm = fakeLlm([JSON.stringify({ reply: '판 발행은 제 권한 밖이라 OP 에 올렸습니다.', actions: [{ cmd: 'release-publish' }] })]);
    const r = await voiceAgent({ card: w.card, body: w.body, ports: { ...w.agentPorts, llm }, now: new Date('2026-12-01T03:00:00Z'), situation: '', primer: '' }, msg(4243, 'HAND-07', '0.4.2 지금 발행해 주세요'));
    expect(w.calls).toEqual([]);
    expect(w.cards.map(c => c.to)).toEqual(['OP']);
    expect(r.escalated).toBe(true);
    expect(r.actions).toEqual(['denied:release-publish']);
  });
});

// BRD-RATE-VS-STOCK-CONFUSION (12-11 20:50 live: ready_to_claim_per_hour 11/h < 50 for 42h · readyCells 52 · the brain answered
// «준비 칸 52개는 목표 50을 넘고 병목은 DSP 배정 … 추가 조치는 없다»): flow and stock ride as two labelled fields, and a flow miss
// refuses «no action» (one retry → the policy fallback row). A met flow may still answer with no commands.
describe('BRD-RATE-VS-STOCK-CONFUSION · flow ≠ stock · a flow miss never ends in «no action»', () => {
  const NO_ACTION = JSON.stringify({ summary: '준비 칸 52개는 목표 50을 넘고 병목은 DSP 배정이며 추가 조치는 없다.', commands: [] });
  const shippedNoPull = (): RightsTurnSpec => { const { pull: _p, ...rest } = rightsTurnSpecOf('brd'); void _p; return rest; };
  const oldSpec: RightsTurnSpec = { rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH', context: [], tab: 'BRD' };

  test('the shipped brd spec: flow = readyToClaimPerH · stock = readyCells (labelled) · 4 breach candidates all rows of the table · fallback ask-dsp', () => {
    const s = rightsTurnSpecOf('brd');
    expect(s.measure).toBe('readyToClaimPerH');
    expect(s.frame?.stock).toBe('readyCells');
    expect(s.frame?.stockLabel).toContain('흐름 아님');
    expect(s.breach?.candidates.map(c => c.row)).toEqual(['ask-dsp', 'cell-add', 'cell-body', 'cell-move']);
    expect(s.breach?.fallback).toBe('ask-dsp');
    const rows = loadRights('graphs/policies/brd.yaml#rights').actions.map(a => a.id);
    for (const c of s.breach!.candidates) expect(rows).toContain(c.row);
    expect(loadCard('brd').policies?.breach_commands_min).toBe(1);
  });
  test('parse refuses stock = measure · a fallback outside the candidates · a candidate without hint', () => {
    const base = { rights: 'graphs/policies/brd.yaml#rights', measure: 'readyToClaimPerH' };
    expect(parseRightsTurnSpec({ ...base, frame: { flow_label: 'f', stock: 'readyToClaimPerH', stock_label: 's' } }).errors.join(' ')).toContain('stock must differ');
    expect(parseRightsTurnSpec({ ...base, breach: { candidates: [{ row: 'cell-add', hint: 'h' }], fallback: 'ask-dsp' } }).errors.join(' ')).toContain('fallback must be one of');
    expect(parseRightsTurnSpec({ ...base, breach: { candidates: [{ row: 'ask-dsp' }], fallback: 'ask-dsp' } }).errors.join(' ')).toContain('candidates must be');
  });
  test('scene OLD (no frame · no breach): flow 11 · stock 52 · brain «no action» → 0 commands run · the turn never saw the stock labelled', async () => {
    const w = world({ ready: 52, claims: 11, spec: oldSpec, turn: [NO_ACTION] });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-11T11:50:00Z'));
    expect(r.kpiOk).toBe(false);
    expect(w.log.length).toBe(1);
    expect(w.calls).toEqual([]);
    expect(w.log[0]!.user).toContain('KPI ready_to_claim_per_hour = 11 (목표 ≥ 50)');
    expect(w.log[0]!.user).not.toContain('재고 readyCells');
  });
  test('scene NEW: flow 11 · stock 52 · brain «no action» twice → refused · one retry · policy fallback ask-dsp runs (≥ 1 action) · recorded', async () => {
    const w = world({ ready: 52, claims: 11, spec: shippedNoPull(), turn: [NO_ACTION, NO_ACTION] });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-11T11:50:00Z'));
    expect(r.kpiOk).toBe(false);
    expect(w.log.length).toBe(2);
    expect(w.log[0]!.user).toContain('흐름 KPI ready_to_claim_per_hour (흐름 — 지난 1h 동안 준비 칸이 claim 된 수 · 시간당) = 11 칸/h · 목표 ≥ 50 칸/h · 위반');
    expect(w.log[0]!.user).toContain('재고 readyCells (재고 — 지금 판에 쌓인 준비 칸 수 · 지금 이 순간 · 흐름 아님) = 52 · 흐름 아님 — 목표 50 와 비교하지 않는다');
    expect(w.log[0]!.system).toContain('«조치 없음» 금지');
    expect(w.log[0]!.system).toContain('ask-dsp = DSP supply-refill 사다리 위임');
    expect(w.log[1]!.user).toContain('## 직전 답 거부');
    const mails = w.calls.filter(c => c.startsWith('mail DSP request'));
    expect(mails.length).toBe(1);
    expect(mails[0]).toContain('DSP supply-refill 사다리 위임');
    expect(mails[0]).toContain('흐름 ready_to_claim_per_hour 11 칸/h < 50 · 재고 readyCells 52');
    expect(w.calls.some(c => c.startsWith('record rights no-action-refused ready_to_claim_per_hour'))).toBe(true);
    expect(r.acted).toEqual(['rights-turn:kpi:ready_to_claim_per_hour']);
  });
  test('scene NEW: first answer empty → the retry picks cell-body (본문 경로 보강) → it runs · no fallback mail', async () => {
    const retry = JSON.stringify({ summary: '본문 경로 보강', commands: [{ cmd: 'cell-body', version: '0.4.12', cell: 'GRAPH-NODE-A', body: 'src/x.ts · bun test x' }] });
    const w = world({ ready: 52, claims: 11, spec: shippedNoPull(), turn: [NO_ACTION, retry] });
    await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-11T11:50:00Z'));
    expect(w.calls).toEqual(['eln ["release","checklist","set","GRAPH-NODE-A","--version","0.4.12","--body","src/x.ts · bun test x"]']);
  });
  test('scene flow met (55 ≥ 50) · stock 52: a turn answering «no action» is allowed — one LLM call · no retry · no fallback', async () => {
    const w = world({ ready: 52, claims: 55, spec: shippedNoPull(), turn: [JSON.stringify({ summary: '흐름 충족', commands: [] })] });
    const now = new Date('2026-12-11T11:50:00Z');
    const obs = await w.body.observe({ now } as never);
    expect(obs.subjects).toEqual([]);
    const res = await w.body.actions['rights-turn']!.run('kpi:ready_to_claim_per_hour', { now, obs, by: 'sim' } as never);
    expect(res.ok).toBe(true);
    expect(w.log.length).toBe(1);
    expect(w.log[0]!.system).not.toContain('«조치 없음» 금지');
    expect(w.calls).toEqual([]);
  });
});
