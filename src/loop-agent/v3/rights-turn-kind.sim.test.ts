// BRD-LOOP-AGENT — the BRD loop on the shared kind rights-turn.observe: synthetic world (situation number ⊕ fake LLM ⊕ recording
// ports). Expectations are independent literals (rule 11): ids, argv, targets and addresses are written out here, never rebuilt
// from the kind, the table or the card.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { simWorldScenarios } from '../../ux-sim/sim-world/elan/elan-sim-scenes.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../../ux-sim/sim-world/kernel.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';
import { loadCard } from '../card.js';
import { tickAgent, voiceAgent } from '../runtime.js';
import { loadRights } from '../../kit/agent-rights/index.js';
import { liveReplacedTab, parseRightsTurnSpec, parseTurn, rightsTurnSpecOf } from './rights-turn-kind.js';
import { fakeLlm, world } from './rights-turn-kind.fixture.js';

test('elan SimKit pack runs the registered BRD rights-turn scene in an isolated universe', async () => {
  const pack = loadSimWorldPack('elan', SIM_WORLD_PACK_ROOT);
  expect(pack.scenarios.some(s => s.id === 'BRD-RATE-VS-STOCK')).toBe(true);
  const scenario = simWorldScenarios.find(s => s.id === 'BRD-RATE-VS-STOCK');
  expect(scenario).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'brd-absorb-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as unknown as SimWorldScenarioContext;
    expect(await scenario!.run(ctx)).toEqual({ ok: true });
    const receipt = events.find(event => event.name === 'elan-sim.receipt')?.data.receipt;
    expect(receipt.verdict).toBe('pass');
    expect(receipt.kind).toBe('rights-turn.observe');
    expect(receipt.ticks[0].kpi).toEqual({ name: 'ready_to_claim_per_hour', value: 11, ok: false });
    expect(receipt.ticks[0].actions.map((action: { row: string }) => action.row)).toEqual(['ask-dsp']);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

describe('BRD-LOOP-AGENT · the plugin and its rights table', () => {
  test('the shipped card: address BRD · L0 OP · control KPI pickable per idle host ≥ 1 · body actions rights-turn ⊕ next-lever', () => {
    const c = loadCard('brd');
    expect(c.address).toBe('BRD');
    expect(c.supervisor).toBe('OP');
    expect(c.kpi).toMatchObject({ name: 'pickable_per_idle', dir: 'at_least', target: 1 });
    expect(c.rights.actions).toEqual(['rights-turn', 'next-lever']); // BRD-BREACH-COOLDOWN-NEXT-LEVER
  });
  test('graphs/policies/brd.yaml#rights: 17 actions · deny list of 9 (release-publish · cut-time-change · merge …)', () => {
    const t = loadRights('graphs/policies/brd.yaml#rights');
    expect(t.agent).toBe('BRD');
    expect(t.actions.map(a => a.id)).toEqual(['accept-request', 'contract-intake', 'cell-add', 'cell-done', 'cell-body', 'cell-retitle', 'cell-priority', 'cell-owner', 'cell-unblock',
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
      { cmd: 'cell-add', version: '0.4.2', id: 'GRAPH-NODE-C', title: '그래프 노드 C', owner: 'TC', priority: 'P1', done: '합성 E4: sim 장면 통과', contract: 'contract-C.yaml' },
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
      'eln ["release","checklist","add","GRAPH-NODE-C","그래프 노드 C","--version","0.4.2","--owner","TC","--priority","P1","--done","합성 E4: sim 장면 통과","--contract","contract-C.yaml","--source","BRD loop"]',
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
      { cmd: 'cell-add', version: '0.4.2', id: 'GRAPH-NODE-D', title: '그래프 노드 D', owner: 'TC', priority: 'P1', done: '합성 E4: sim 통과', contract: 'contract-D.yaml' },
    ] })]);
    const r = await voiceAgent({ card: w.card, body: w.body, ports: { ...w.agentPorts, llm }, now: new Date('2026-12-01T03:00:00Z'), situation: '', primer: '' }, msg(4242, 'TC', '0.4.2 에 GRAPH-NODE-D 칸 등록해 주세요'));
    expect(r.folded).toBe(false);
    expect(w.calls).toEqual([
      'record rights request msg:4242 | 접수 — 담당 BRD · 항목: GRAPH-NODE-D 등록',
      'receipt 4242 accepted',
      'eln ["release","checklist","add","GRAPH-NODE-D","그래프 노드 D","--version","0.4.2","--owner","TC","--priority","P1","--done","합성 E4: sim 통과","--contract","contract-D.yaml","--source","BRD loop"]',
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
