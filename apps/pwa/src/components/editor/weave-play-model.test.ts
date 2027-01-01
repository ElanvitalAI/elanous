import { describe, expect, test } from 'bun:test';
import { NexusApiError } from '@/nexus/client';
import { getWeavePlayAssumptions, playWeave, PLAY_DOOR_MISSING, WEAVE_PLAY_OUTPUT_POLICY } from '@/lib/weave-play-api';
import type { EdgeReport, PlayOutput } from '../../../../../src/nexus/api/weave-play-wire';
import { FAKE_ASSUMPTIONS, FAKE_GRAPH, FAKE_GRAPH_ID, fakePlayDoor } from './weave-play-fake';
import {
  activeSet, canvasStatusOf, changedWith, continueRequest, designImageSrc, designOutputView, edgeRowsSorted, elanSimUnlinked, emptySession, failedPlaySteps, liveEditDraft, outputTabs,
  overlayLedgerOf, parseSetYaml, parseWeavePlayOutputPolicy, parseWebPreviewSizes, passRateText, phaseOf, pickOutputTab, playOverlay,
  playRequest, playStatusLine, renderWebPreview, setDiffLines, setYaml, stripAnsi, terminalView, terminalWorkbenchCell, TERMINAL_EMPTY_LINE,
  valueOf, WEB_PREVIEW_SIZES, webSandboxFrame,
} from './weave-play-model';

test('failed steps use ordered recorded reasons and omit recovered or unknown nodes', () => {
  const exit = (seq: number, node: string, outcome: string, reason?: string) => ({ seq, ts: '', type: 'node-exit' as const, node, outcome, reason });
  expect(failedPlaySteps([])).toEqual([]);
  expect(failedPlaySteps([exit(3, 'a', 'error', 'later'), exit(1, 'a', 'failed', 'first'), exit(2, 'b', 'failed'), exit(4, 'b', 'done'), exit(5, 'c', 'unknown', 'not an error')])).toEqual([{ node: 'a', reason: 'first' }]);
  expect(failedPlaySteps([exit(1, 'x', 'failed', '  ')])).toEqual([{ node: 'x', reason: null }]);
});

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

  test('a blocked publish keeps earlier completed nodes green', async () => {
    const door = fakePlayDoor(2);
    const phase = phaseOf(await playWeave(door.client, FAKE_GRAPH_ID, playRequest(intent)));
    if (!('result' in phase)) throw new Error('Expected a play result');
    const steps = phase.result.steps.map(step =>
      step.type === 'node-exit' && step.node === 'publish' ? { ...step, outcome: 'blocked' } : step);
    expect(canvasStatusOf({ ...phase.result, steps })).toEqual({
      intake: 'done', draft: 'done', review: 'done', publish: 'blocked',
    });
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


describe('WEAVE-PLAY-OUTPUT-WEB sandbox iframe', () => {
  test('web sizes are the policy three (phone · tablet · desktop) — no size is invented here', () => {
    expect(WEB_PREVIEW_SIZES.map((s) => s.id)).toEqual(['phone', 'tablet', 'desktop']);
    expect(parseWebPreviewSizes({ version: 1, sim: { web_sizes: WEB_PREVIEW_SIZES.map((s) => ({ id: s.id, width_px: s.widthPx, height_px: s.heightPx })) } })).toEqual(WEB_PREVIEW_SIZES);
    expect(() => parseWebPreviewSizes({ version: 1, sim: { web_sizes: [{ id: 'phone', width_px: 1, height_px: 1 }] } })).toThrow(/phone, tablet and desktop/);
  });

  test('a script tag is stripped (실행 0) and the same static document is the srcdoc at every size', () => {
    const html = '<h1>Release</h1><script>window.ran = 1</script><p>notes</p><script src="x.js"></script>';
    const frame = webSandboxFrame(html);
    expect(frame.sandbox).toBe('');
    expect(frame.scriptsRemoved).toBe(2);
    expect(frame.srcdoc).toBe('<h1>Release</h1><p>notes</p>');
    expect(frame.srcdoc.toLowerCase()).not.toContain('<script');
    expect(frame.sizes).toBe(WEB_PREVIEW_SIZES);
    expect(frame.sizes).toHaveLength(3);
    const again = webSandboxFrame(html);
    expect(again.srcdoc).toBe(frame.srcdoc);
    expect(renderWebPreview(frame, 40)).toEqual(renderWebPreview(again, 40));
    expect(renderWebPreview(frame, 20).every((line) => line.length <= 20)).toBe(true);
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

describe('WEAVE-PLAY-OUTPUT-TERMINAL terminal output (ANSI stripped · monospace tail · [전체] · Workbench cell adapter)', () => {
  const tail = WEAVE_PLAY_OUTPUT_POLICY.terminalTailLines;
  const out = (body: string): PlayOutput => ({ kind: 'terminal', node: 'build', title: 'bun test', body });

  test('the tail length is read from graphs/policies/weave-play.yaml (text or parsed) — malformed fails closed', () => {
    expect(tail).toBe(20);
    expect(parseWeavePlayOutputPolicy('version: 1\nsim:\n  terminal_tail_lines: 7\n').terminalTailLines).toBe(7);
    expect(() => parseWeavePlayOutputPolicy({ version: 1, sim: { terminal_tail_lines: 0 } })).toThrow();
    expect(() => parseWeavePlayOutputPolicy({ version: 1, sim: {} })).toThrow();
  });

  test('ANSI colour / cursor / OSC sequences are stripped · CRLF and lone CR collapse to the visible line', () => {
    expect(stripAnsi('\u001b[32mok\u001b[0m \u001b[1;31mFAIL\u001b[m')).toBe('ok FAIL');
    expect(stripAnsi('\u001b]0;title\u0007a\u001b[2Kb\u001b[?25l')).toBe('ab');
    expect(stripAnsi('x\r\ny')).toBe('x\ny');
    expect(stripAnsi('10%\r50%\r100%')).toBe('100%');
  });

  test('a long output shows only the last N lines · [전체] opens every line', () => {
    const body = Array.from({ length: tail + 5 }, (_, i) => `\u001b[33mline ${i + 1}\u001b[0m`).join('\n') + '\n';
    const view = terminalView(body, tail);
    expect(view.total).toBe(tail + 5);
    expect(view.lines).toHaveLength(tail);
    expect(view.lines[0]).toBe('line 6');
    expect(view.lines.at(-1)).toBe(`line ${tail + 5}`);
    expect(view.hidden).toBe(5);
    expect(view.canExpand).toBe(true);
    expect(view.full).toEndWith('line 25\n');
    expect(view.full).not.toContain('\u001b');
    const open = terminalView(body, tail, true);
    expect(open.lines).toHaveLength(tail + 5);
    expect(open.hidden).toBe(0);
    expect(open.canExpand).toBe(true);
  });

  test('a short output shows whole with no [전체]', () => {
    const view = terminalView('a\nb', tail);
    expect(view).toMatchObject({ lines: ['a', 'b'], total: 2, hidden: 0, canExpand: false, empty: false });
  });

  test('E1 an empty (or ANSI-only / blank) output is one «No output» line', () => {
    for (const body of ['', '\n\n', '\u001b[0m', '   \n\t']) {
      expect(terminalView(body, tail)).toMatchObject({ lines: [TERMINAL_EMPTY_LINE], total: 0, hidden: 0, canExpand: false, empty: true });
    }
    expect(TERMINAL_EMPTY_LINE).toBe('No output');
  });

  test('the Workbench terminal cell gets the same view through one adapter (no new widget contract)', () => {
    const body = Array.from({ length: tail + 1 }, (_, i) => `l${i}`).join('\n');
    const cell = terminalWorkbenchCell(out(body), tail);
    expect(cell).toMatchObject({ surface: 'workbench.terminal', node: 'build', title: 'bun test', monospace: true });
    expect(cell.view).toEqual(terminalView(body, tail));
    expect(terminalWorkbenchCell(out(body), tail, true).view.lines).toHaveLength(tail + 1);
    expect(terminalWorkbenchCell(out(''), tail).view.lines).toEqual(['No output']);
  });
});

test('design media opens the exact project frame and unsafe URLs never fall back to a frame', () => {
  const view = (mediaRef?: string) => designOutputView({ kind: 'design', node: 'n', title: 'Draft', body: '',
    design: { boardId: 'checkout', frameId: 'payment', projectId: 'shop', mediaRef } });
  const href = '/design/canvas?board=checkout&frame=payment&project=shop';
  expect(view('design/artifact')).toEqual({ src: null, href, reason: null,
    target: { boardId: 'checkout', frameId: 'payment', projectId: 'shop' } });
  for (const src of ['data:image/png;base64,AA==', 'https://example.org/preview?id=1']) {
    expect(view(src)).toMatchObject({ src, href, reason: null });
  }
  expect(view()).toMatchObject({ href: null, target: null, reason: 'mediaRef 없음' });
  for (const bad of ['javascript:alert(1)', '//host/x.png', 'https://', 'https://user:pw@host/x.png', 'data:text/html,x']) {
    expect(view(bad)).toEqual({ src: null, href: null, target: null, reason: '시안 이미지 주소를 사용할 수 없음' });
  }
});
