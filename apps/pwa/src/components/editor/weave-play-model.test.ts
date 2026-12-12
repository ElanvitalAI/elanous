import { describe, expect, test } from 'bun:test';
import { NexusApiError } from '@/nexus/client';
import { getWeavePlayAssumptions, playWeave, PLAY_DOOR_MISSING } from '@/lib/weave-play-api';
import type { EdgeReport, PlayOutput } from '../../../../../src/nexus/api/weave-play-wire';
import { FAKE_ASSUMPTIONS, FAKE_GRAPH, FAKE_GRAPH_ID, fakePlayDoor } from './weave-play-fake';
import {
  activeSet, canvasStatusOf, changedWith, continueRequest, designImageSrc, edgeRowsSorted, elanSimUnlinked, emptySession, liveEditDraft, outputTabs,
  overlayLedgerOf, parseSetYaml, passRateText, phaseOf, pickOutputTab, playOverlay, playRequest, playStatusLine, setDiffLines, setYaml, valueOf,
} from './weave-play-model';

const intent = { graphId: FAKE_GRAPH_ID, yaml: 'nodes: []', set: '기본' };
const Y = { yaml: 'nodes: []' };

describe('WEAVE-PLAY-CANVAS request shapes', () => {
  test('▶ plays what the canvas draws in sim — the canvas YAML always travels (empty text = the stored version)', () => {
    expect(playRequest(intent)).toEqual({ universe: 'sim', set: '기본', ...Y });
    expect(playRequest({ ...intent, yaml: '  ' })).toEqual({ universe: 'sim', set: '기본' });
  });

  test('⏭ 여기부터 sends `from` (with the last Play as upstream source) · ⏸ sends `stopBefore` · 엣지 N sends count ⊕ seed', () => {
    expect(playRequest({ ...intent, from: 'review', recordedPlayId: 'play-1' })).toEqual({ universe: 'sim', set: '기본', ...Y, from: 'review', recordedPlayId: 'play-1' });
    expect(playRequest({ ...intent, recordedPlayId: 'play-1' })).toEqual({ universe: 'sim', set: '기본', ...Y });
    expect(playRequest({ ...intent, stopBefore: 'draft' })).toEqual({ universe: 'sim', set: '기본', ...Y, stopBefore: 'draft' });
    expect(playRequest({ ...intent, edges: { count: 12, seed: 3 } })).toEqual({ universe: 'sim', set: '기본', ...Y, edges: { count: 12, seed: 3 } });
    expect(playRequest({ ...intent, edges: { count: 0, seed: 3 } })).toEqual({ universe: 'sim', set: '기본', ...Y });
  });

  test('live edit: paused node → draft from graph `with` ⊕ set vars → continue request carries only changed keys', async () => {
    const door = fakePlayDoor(1);
    const paused = phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest({ ...intent, stopBefore: 'draft' })));
    expect(paused.kind).toBe('paused');
    const result = 'result' in paused ? paused.result : null;
    const set = { name: 'x', vars: { draft: { maxWords: 'short' } } };
    const draft = liveEditDraft(result!, FAKE_GRAPH, set)!;
    expect(draft.node).toBe('draft');
    expect(draft.base).toEqual({ tone: 'formal', maxWords: 'short' });
    expect(draft.values).toEqual({ tone: 'formal', maxWords: 'short' });
    expect(continueRequest(result!, draft, '기본')).toBeNull();
    const edited = { ...draft, values: { ...draft.values, tone: 'casual', maxWords: 'short' }, why: ' 더 가볍게 ' };
    expect(changedWith(edited)).toEqual({ tone: 'casual' });
    expect(continueRequest(result!, edited, '기본')).toEqual({
      universe: 'sim', set: '기본', continuePlayId: result!.playId, override: { node: 'draft', with: { tone: 'casual' }, why: '더 가볍게' },
    });
    expect(continueRequest(result!, edited, '기본', 'graph_id: g')).toMatchObject({ yaml: 'graph_id: g', continuePlayId: result!.playId });
    expect(liveEditDraft({ ...result!, status: 'done' }, FAKE_GRAPH, null)).toBeNull();
    // The door's pausedWith (the node's live `with`) wins over the canvas graph and the set vars.
    expect(liveEditDraft({ ...result!, pausedWith: { ask: 'live', n: 2 } }, FAKE_GRAPH, set)!.values).toEqual({ ask: 'live', n: '2' });
  });

  test('typed values read back as JSON when they parse, else as text', () => {
    expect(valueOf('12')).toBe(12);
    expect(valueOf('true')).toBe(true);
    expect(valueOf('[1,2]')).toEqual([1, 2]);
    expect(valueOf('casual')).toBe('casual');
    expect(valueOf('  ')).toBe('');
    expect(valueOf('true', 'false')).toBe('true');
    expect(valueOf('123', 'abc')).toBe('123');
  });

  test('live edit keeps string-typed values strings and never overrides an untouched key', () => {
    const draft = { node: 'n', base: { flag: 'true', count: '123', nothing: 'null', n: 5, list: [1] }, values: {} as Record<string, string>, why: '' };
    const filled = { ...draft, values: { flag: 'true', count: '123', nothing: 'null', n: '5', list: '[1]' } };
    expect(changedWith(filled)).toEqual({});
    expect(changedWith({ ...filled, values: { ...filled.values, n: '6' } })).toEqual({ n: 6 });
    expect(changedWith({ ...filled, values: { ...filled.values, count: '124' } })).toEqual({ count: '124' });
    expect(changedWith({ ...filled, values: { ...filled.values, extra: '' } })).toEqual({});
    expect(changedWith({ ...filled, values: { ...filled.values, extra: '7' } })).toEqual({ extra: 7 });
  });
});

describe('WEAVE-PLAY-CANVAS phase machine ⊕ overlay', () => {
  test('idle → done: steps go through runOverlay untouched and become canvas colours', async () => {
    const door = fakePlayDoor(2);
    const phase = phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest(intent)));
    expect(phase.kind).toBe('done');
    const result = 'result' in phase ? phase.result : null;
    expect(overlayLedgerOf(result!).steps).toBe(result!.steps);
    expect(playOverlay(result!).finished).toBe(true);
    expect(canvasStatusOf(result!)).toEqual({ intake: 'done', draft: 'done', review: 'done', publish: 'done' });
    expect(playStatusLine(phase)).toBe('플레이 · sim · 기본 · 끝남 · 노드 4 · 0원');
  });

  test('another set takes the other exit — failed review → escalate waits for a person', async () => {
    const door = fakePlayDoor(1);
    const phase = phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest({ ...intent, set: '거절' })));
    expect(phase.kind).toBe('needs-human');
    const status = canvasStatusOf('result' in phase ? phase.result : (null as never));
    expect(status.review).toBe('failed');
    expect(status.escalate).toBe('awaiting_approval');
    expect(status.publish).toBeUndefined();
  });

  test('paused: the breakpoint node is marked waiting for a person; nodes past it stay uncoloured', async () => {
    const door = fakePlayDoor(1);
    const phase = phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest({ ...intent, stopBefore: 'review' })));
    const result = 'result' in phase ? phase.result : null;
    expect(canvasStatusOf(result!)).toEqual({ intake: 'done', draft: 'done', review: 'awaiting_approval' });
    expect(playStatusLine(phase)).toContain('멈춤 review 앞');
  });

  test('a refusal keeps the server lines; a missing door says so', async () => {
    const door = fakePlayDoor(1);
    expect(phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest({ ...intent, set: '없음' })))).toEqual({
      kind: 'refused', error: "가정 세트 '없음' 가 없습니다", lines: ['기본', '거절'] });
    expect(await playWeave({}, FAKE_GRAPH_ID, playRequest(intent))).toEqual({ ok: false, error: PLAY_DOOR_MISSING });
    const throwing = { playWeave: async () => { throw new NexusApiError(422, '/v1/graphs/x/play', { ok: false, error: 'invalid-graph', lines: ['노드 없음'] }); } };
    expect(await playWeave(throwing, 'x', {})).toEqual({ ok: false, error: 'invalid-graph', lines: ['노드 없음'] });
    const forbidden = { playWeave: async () => { throw new NexusApiError(403, '/v1/graphs/x/play', null); } };
    expect(await playWeave(forbidden, 'x', {})).toEqual({ ok: false, error: '운영자만 플레이할 수 있습니다' });
    expect(playStatusLine({ kind: 'refused', error: 'x', lines: [] })).toBe('플레이 거절 — x');
  });

  test('assumptions: unreadable → the built-in «기본» still lets the user Play', async () => {
    const read = await getWeavePlayAssumptions({ getWeavePlayAssumptions: async () => { throw new NexusApiError(404, '/', null); } }, 'g');
    expect(read.ok).toBe(false);
    expect(read.doc.sets.map((s) => s.name)).toEqual(['기본']);
    expect(activeSet({ doc: FAKE_ASSUMPTIONS, set: '' })?.name).toBe('기본');
    expect(activeSet({ doc: FAKE_ASSUMPTIONS, set: '거절' })?.name).toBe('거절');
    expect(emptySession('g').edgeCount).toBe(12);
  });
});

describe('WEAVE-PLAY-CANVAS tables ⊕ tabs ⊕ sets', () => {
  test('edge rows: failures first, then axis; pass rate «11/12 · 92%»', async () => {
    const door = fakePlayDoor(1);
    const response = await playWeave(door.client, FAKE_GRAPH_ID, playRequest({ ...intent, edges: { count: 12, seed: 1 } }));
    const edges = (response.ok ? response.edges : null) as EdgeReport;
    expect(passRateText(edges)).toBe('11/12 · 92%');
    const rows = edgeRowsSorted(edges);
    expect(rows[0]!.pass).toBe(false);
    expect(rows.slice(1).every((r) => r.pass)).toBe(true);
    expect(rows.slice(1).map((r) => r.axis)).toEqual([...rows.slice(1).map((r) => r.axis)].sort());
    expect(passRateText({ count: 0, seed: 1, passed: 0, rate: 0, rows: [] })).toBe('0/0 · 0%');
  });

  test('output tabs keep a fixed order; an unknown kind becomes json; the chosen tab sticks while it has outputs', () => {
    const outputs = [
      { kind: 'message', node: 'a', title: 'm', body: 'hi' },
      { kind: 'web', node: 'b', title: 'w', body: '<p/>' },
      { kind: 'video', node: 'c', title: 'v', body: '{}' } as unknown as PlayOutput,
    ] as PlayOutput[];
    expect(outputTabs(outputs)).toEqual(['web', 'message', 'json']);
    expect(pickOutputTab(outputs, null)).toBe('web');
    expect(pickOutputTab(outputs, 'message')).toBe('message');
    expect(pickOutputTab(outputs, 'terminal')).toBe('web');
    expect(pickOutputTab([], 'web')).toBeNull();
    expect(designImageSrc('https://x.test/a.png')).toBe('https://x.test/a.png');
    expect(designImageSrc('data:image/png;base64,AA')).toBe('data:image/png;base64,AA');
    expect(designImageSrc('figma: frame 10')).toBeNull();
  });

  test('set preview round-trips; diff counts lines that differ (name ignored)', () => {
    const [a, b] = FAKE_ASSUMPTIONS.sets;
    expect(parseSetYaml(setYaml(a!))).toEqual(a!);
    expect(setDiffLines(a!, a!)).toBe(0);
    expect(setDiffLines(a!, { ...a!, name: 'other' })).toBe(0);
    expect(setDiffLines(a!, b!)).not.toBe(0);
  });

  test('Elan / organ nodes are marked «엘란 시뮬 미연결» (M0); other kinds are not', () => {
    const graph = { ...FAKE_GRAPH, nodes: [...FAKE_GRAPH.nodes, { ...FAKE_GRAPH.nodes[0]!, id: 'crew', kind: 'organ' },
      { ...FAKE_GRAPH.nodes[0]!, id: 'scout', kind: 'elan.task' }, { ...FAKE_GRAPH.nodes[0]!, id: 'elanish', kind: 'elanous-agent' }] };
    expect(elanSimUnlinked(graph, 'crew')).toBe(true);
    expect(elanSimUnlinked(graph, 'scout')).toBe(true);
    expect(elanSimUnlinked(graph, 'elanish')).toBe(false);
    expect(elanSimUnlinked(graph, 'draft')).toBe(false);
    expect(elanSimUnlinked(null, 'crew')).toBe(false);
  });
});
