import { describe, expect, test } from 'bun:test';
import { loadCard } from '../card.js';
import { tickAgent } from '../runtime.js';
import { loadRights } from '../../kit/agent-rights/index.js';
import { parseRightsTurnSpec, rightsTurnSpecOf, type RightsTurnSpec } from './rights-turn-kind.js';
import { world } from './rights-turn-kind.fixture.js';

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
