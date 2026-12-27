import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickAgent } from '../runtime.js';
import { world, type Cell } from './rights-turn-kind.fixture.js';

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
  test('supply breach on consecutive turns still reaches the LLM after pull cooldown', async () => {
    const boards: Record<string, Cell[]> = { '0.4.10': [], '0.4.11': next40() };
    const answer = JSON.stringify({ summary: 'LLM turn', commands: [{ cmd: 'cell-body', version: '0.4.12', cell: 'GRAPH-NODE-A', body: 'src/x.ts · bun test x' }] });
    const w = world({ ready: 0, claims: 0, pull: true, boards, turn: [answer, answer] });
    const firstNow = new Date('2026-12-10T00:30:00Z');
    const obs = await w.body.observe({ now: firstNow } as never);
    const action = w.body.actions['rights-turn']!;
    await action.run('supply:breach', { now: firstNow, obs, by: 'sim' } as never);
    await action.run('supply:breach', { now: new Date('2026-12-10T00:31:00Z'), obs, by: 'sim' } as never);
    expect(w.log.length).toBe(2);
    expect(w.log[1]!.user).toContain('The policy pull is on cooldown; continue with the LLM decision without running another pull.');
    expect(w.calls.filter(c => c.includes('GRAPH-NODE-A')).length).toBe(2);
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
