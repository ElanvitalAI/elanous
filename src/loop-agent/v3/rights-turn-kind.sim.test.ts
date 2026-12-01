// BRD-LOOP-AGENT — the BRD loop on the shared kind rights-turn.observe: synthetic world (situation number ⊕ fake LLM ⊕ recording
// ports). Expectations are independent literals (rule 11): ids, argv, targets and addresses are written out here, never rebuilt
// from the kind, the table or the card.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, voiceAgent, type AgentPorts, type VoiceLlm } from '../runtime.js';
import { loadRights, type RightsPorts } from '../../kit/agent-rights/index.js';
import { createRightsTurnBody, liveReplacedTab, parseRightsTurnSpec, parseTurn, type RightsTurnDeps } from './rights-turn-kind.js';

const fakeLlm = (answers: string[], log: Array<{ system: string; user: string }> = []): VoiceLlm => ({
  async complete(system, user) { log.push({ system, user }); return { text: answers.shift() ?? '{"summary":"없음","commands":[]}', model: 'fake/sim' }; },
});

function world(o: { ready: number | null; tabLive?: boolean; turn?: string[]; noLlm?: boolean }) {
  const root = mkdtempSync(join(tmpdir(), 'brd-loop-'));
  const card = loadCard('brd');
  const calls: string[] = [];
  const cards: Array<{ key: string; to: string; body: string }> = [];
  const log: Array<{ system: string; user: string }> = [];
  const ports: RightsPorts = {
    record: (kind, subject, why) => { calls.push(`record ${kind} ${subject} | ${why}`); return 'case:rights:sim'; },
    receipt: (m, s) => { calls.push(`receipt ${m} ${s}`); return true; },
    mail: (to, body, kind) => { calls.push(`mail ${to} ${kind} ${body}`); return 501; },
    eln: argv => { calls.push(`eln ${JSON.stringify(argv)}`); return { ok: true, out: '' }; },
  };
  const deps: RightsTurnDeps = {
    spec: () => ({ rights: 'graphs/policies/brd.yaml#rights', measure: 'readyCells', context: [['release', 'checklist', 'green-triage', '--json']], tab: 'BRD' }),
    table: ref => loadRights(ref),
    measure: key => (key === 'readyCells' ? o.ready : null),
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
  test('the shipped card: address BRD · L0 OP · KPI ready_cells ≥ 20 · one body action rights-turn', () => {
    const c = loadCard('brd');
    expect(c.address).toBe('BRD');
    expect(c.supervisor).toBe('OP');
    expect(c.kpi).toMatchObject({ name: 'ready_cells', dir: 'at_least', target: 20 });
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
    expect(parseTurn('잡음 {"summary":"당김","commands":[{"cmd":"cell-move"},{"x":1}]}')).toEqual({ summary: '당김', commands: [{ cmd: 'cell-move' }] });
  });
  test('liveReplacedTab: the brd plugin names tab BRD — live probe → BRD · dead → null · an agent without rights_turn → null', () => {
    expect(liveReplacedTab('brd', a => a === 'BRD')).toBe('BRD');
    expect(liveReplacedTab('brd', () => false)).toBeNull();
    expect(liveReplacedTab('admin', () => true)).toBeNull();
  });
});

describe('BRD-LOOP-AGENT · synthetic supply (준비 칸 < 목표 → BRD 틱이 칸을 승격·당김·등록)', () => {
  test('ready 3 < 20 → one rights-turn → unblock · pull · add run as eln argv · DSP asked', async () => {
    const w = world({ ready: 3, turn: [JSON.stringify({ summary: '선행 비우기 1 · 당김 1 · 새 칸 1', commands: [
      { cmd: 'cell-unblock', version: '0.4.2', cell: 'GRAPH-NODE-A', why: '선행 GRAPH-ROOT 는 이미 착지' },
      { cmd: 'cell-move', cell: 'GRAPH-NODE-B', from: '0.4.3', to: '0.4.2', reason: '준비 칸 부족' },
      { cmd: 'cell-add', version: '0.4.2', id: 'GRAPH-NODE-C', title: '그래프 노드 C', owner: 'TC', priority: 'P1', done: '합성 E4: sim 장면 통과' },
      { cmd: 'ask-dsp', cell: 'GRAPH-NODE-A', why: '준비됨' },
    ] })] });
    const r = await tickAgent(w.card, w.body, w.agentPorts, new Date('2026-12-01T03:00:00Z'));
    expect(r.kpi).toBe(3);
    expect(r.kpiOk).toBe(false);
    expect(r.acted).toEqual(['rights-turn:kpi:ready_cells']);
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
  test('ready 25 ≥ 20 → no turn · no LLM call', async () => {
    const w = world({ ready: 25, turn: ['{"commands":[{"cmd":"cell-add"}]}'] });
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
