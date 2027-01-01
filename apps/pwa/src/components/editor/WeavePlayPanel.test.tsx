import { describe, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { DaemonContext, type DaemonContextValue } from '../providers/DaemonProvider';
import { createDesignBoard } from '../../../../../src/design/design-model';
import { WeavePlayOutputs, WeavePlayFailures } from './WeavePlayPanel';
import type { RunStep } from '../../../../../src/self-implement/run-step-types';

test('failed Play steps open the first recorded error, not a later retry or invented error', () => {
  const steps: RunStep[] = [
    { seq: 1, ts: '1', type: 'node-exit', node: 'build', outcome: 'failed', reason: 'compiler: missing module' },
    { seq: 2, ts: '2', type: 'node-exit', node: 'build', outcome: 'error', reason: 'later retry' },
    { seq: 3, ts: '3', type: 'node-exit', node: 'test', outcome: 'failed' },
    { seq: 4, ts: '4', type: 'node-exit', node: 'unknown', outcome: 'unknown', reason: 'not a failure' },
  ];
  let tree!: ReturnType<typeof create>;
  act(() => { tree = create(<WeavePlayFailures steps={steps} />); });
  expect(byEl(tree.root, 'weave.play.failure')).toHaveLength(2);
  act(() => { byEl(tree.root, 'weave.play.failure')[0]!.props.onClick(); });
  expect(text(oneEl(tree.root, 'weave.play.failure.reason'))).toBe('compiler: missing module');
  act(() => { byEl(tree.root, 'weave.play.failure')[1]!.props.onClick(); });
  expect(text(oneEl(tree.root, 'weave.play.failure.reason'))).toBe('No error was recorded.');
  act(() => tree.unmount());
});
import { FAKE_GRAPH } from './weave-play-fake';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, change, click, mount, oneEl, text } from './weave-play-test-harness';

describe('WEAVE-PLAY-CANVAS result panel', () => {
  test('output widget: web is a script-less sandbox iframe, terminal a pre, message a bubble; tabs switch', async () => {
    const door = fakePlayDoor(1);
    const { tree, root } = await mount(door);
    await click(oneEl(root, 'weave.play.run'));
    const frame = oneEl(root, 'weave.play.output.web');
    expect(frame.type).toBe('div');
    expect(frame.props['data-scripts']).toBe(0);
    for (const id of ['phone', 'tablet', 'desktop']) {
      const sized = oneEl(root, `weave.play.output.web.size.${id}`);
      expect(sized.type).toBe('iframe');
      expect(sized.props.sandbox).toBe('');
      expect(sized.props.srcDoc).toContain('<h1>Release notes</h1>');
      expect(String(sized.props.srcDoc).toLowerCase()).not.toContain('<script');
    }
    await click(oneEl(root, 'weave.play.output.tab.terminal'));
    expect(oneEl(root, 'weave.play.output.terminal').type).toBe('pre');
    await click(oneEl(root, 'weave.play.output.tab.message'));
    expect(text(oneEl(root, 'weave.play.output.message'))).toBe('릴리스 노트 (formal)');
    expect(byEl(root, 'weave.play.live-edit')).toHaveLength(0);
    act(() => tree.unmount());
  });

  test('⏸ → paused → edit tone → 바꾸고 이어 돌리기 → one intervention row; 정본으로 굳히기 stays off (M1)', async () => {
    const door = fakePlayDoor(1);
    const { tree, root, seen } = await mount(door);
    await change(oneEl(root, 'weave.play.target'), 'draft');
    await click(oneEl(root, 'weave.play.stop-before'));
    expect(seen.at(-1)).toEqual({ intake: 'done', draft: 'awaiting_approval' });
    expect(text(oneEl(root, 'weave.play.live-edit'))).toContain('sim 에서만 자유');
    expect(oneEl(root, 'weave.play.live-edit.promote').props.disabled).toBe(true);
    expect(oneEl(root, 'weave.play.live-edit.promote').props.title).toBe('기존 diff 엔진으로(M1)');
    expect(oneEl(root, 'weave.play.live-edit.continue').props.disabled).toBe(true);
    await change(oneEl(root, 'weave.play.live-edit.value.tone'), 'casual');
    await click(oneEl(root, 'weave.play.live-edit.continue'));
    expect(door.requests.at(-1)).toEqual({ universe: 'sim', set: '기본', yaml: 'draft-yaml', continuePlayId: 'play-1-1', override: { node: 'draft', with: { tone: 'casual' } } });
    const rows = oneEl(root, 'weave.play.interventions');
    expect(text(rows)).toContain('개입 1');
    expect(text(rows)).toContain('{"tone":"formal"} → {"tone":"casual"}');
    expect(seen.at(-1)).toMatchObject({ draft: 'done', publish: 'done' });
    act(() => tree.unmount());
  });

  test('엣지 12 → table with failures first and «11/12 · 92%»; a row click repaints the canvas with that Play', async () => {
    const door = fakePlayDoor(1);
    const { tree, root, seen } = await mount(door);
    await click(oneEl(root, 'weave.play.edges.run'));
    expect(door.requests.at(-1)).toEqual({ universe: 'sim', set: '기본', yaml: 'draft-yaml', edges: { count: 12, seed: 1 } });
    expect(text(oneEl(root, 'weave.play.edge-rate'))).toBe('11/12 · 92%');
    const rows = byEl(root, 'weave.play.edge-row');
    expect(rows).toHaveLength(12);
    expect(rows[0]!.props['data-pass']).toBe('fail');
    await click(rows[0]!);
    expect(seen.at(-1)).toBeDefined();
    expect(text(oneEl(root, 'weave.play.panel'))).toContain('엣지 플레이 play-1-1-e12');
    await click(oneEl(root, 'weave.play.show-main'));
    expect(text(oneEl(root, 'weave.play.panel'))).not.toContain('엣지 플레이');
    act(() => tree.unmount());
  });

  test('set preview shows the YAML and the line difference to the other set', async () => {
    const door = fakePlayDoor(1);
    const { tree, root } = await mount(door);
    await click(oneEl(root, 'weave.play.run'));
    const preview = text(oneEl(root, 'weave.play.set-preview'));
    expect(preview).toContain('가정 세트(Assumptions) · 기본');
    expect(preview).toMatch(/거절 와 차이 \d+ 줄/);
    expect(preview).toContain('llm: replay');
    act(() => tree.unmount());
  });

  test('an Elan / organ node output carries the «엘란 시뮬 미연결» chip', () => {
    const graph = { ...FAKE_GRAPH, nodes: [...FAKE_GRAPH.nodes, { ...FAKE_GRAPH.nodes[0]!, id: 'crew', kind: 'organ' }] };
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(<WeavePlayOutputs graph={graph} outputs={[{ kind: 'message', node: 'crew', title: 't', body: 'b' }, { kind: 'message', node: 'draft', title: 't', body: 'b' }]} />); });
    expect(byEl(tree.root, 'weave.play.output.elan-sim-unlinked')).toHaveLength(1);
    act(() => tree.unmount());
  });

  test('design output draws the thumbnail, keeps the exact canvas target, and explains missing media', () => {
    let tree!: ReturnType<typeof create>;
    const output = { kind: 'design', node: 'generate', title: 'Signup', body: '' } as const;
    act(() => { tree = create(<WeavePlayOutputs outputs={[
      { ...output, design: { mediaRef: 'https://example.test/signup.png', boardId: 'signup', frameId: 'variant & 2', projectId: 'shop' } },
      { ...output, design: { boardId: 'signup', frameId: 'draft', reason: '시안 생성 중단' } },
      { ...output, design: { mediaRef: ' ' } },
    ]} />); });
    expect(oneEl(tree.root, 'weave.play.output.design.thumbnail').props.src).toBe('https://example.test/signup.png');
    expect(oneEl(tree.root, 'weave.play.output.design.open').props.href).toBe('/design/canvas?board=signup&frame=variant%20%26%202&project=shop');
    expect(tree.root.findAllByProps({ 'data-el': 'weave.play.output.design.reason' }).map(text))
      .toEqual(['시안 생성 중단', 'mediaRef 없음']);
    act(() => tree.unmount());
  });

  test('an opaque media reference reuses the stored frame preview', async () => {
    const board = createDesignBoard({
      id: 'signup', projectId: 'shop', title: 'Signup', updatedAt: '2026-12-14T00:00:00Z',
      frames: [
        { id: 'original', title: 'Original', stepId: null, device: 'web', width: 800, height: 600, layers: [] },
        { id: 'variant', title: 'Variant', stepId: null, device: 'web', width: 800, height: 600,
          layers: [{ id: 'heading', kind: 'text', name: 'Generated heading', tokenRefs: {} }] },
      ],
    });
    const requests: string[] = [];
    const daemon = { client: { fetchResponse: async (path: string) => {
      requests.push(path);
      return Response.json({ ok: true, board });
    } } } as unknown as DaemonContextValue;
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(<DaemonContext.Provider value={daemon}>
        <WeavePlayOutputs outputs={[{ kind: 'design', node: 'generate', title: 'Signup', body: '',
          design: { mediaRef: 'design/signup/variant', boardId: 'signup', frameId: 'variant', projectId: 'shop' } }]} />
      </DaemonContext.Provider>);
    });
    expect(requests).toEqual(['/v1/design/boards/signup?project=shop']);
    expect(oneEl(tree.root, 'design.canvas.frame').props['data-frame-id']).toBe('variant');
    expect(text(oneEl(tree.root, 'weave.play.output.design.thumbnail'))).toContain('Generated heading');
    act(() => tree.unmount());
  });

  test('WEAVE-PLAY-OUTPUT-TERMINAL: terminal draws the ANSI-stripped tail; [전체] opens every line; empty = «No output»', () => {
    const body = Array.from({ length: 23 }, (_, i) => `\u001b[32mrow ${i + 1}\u001b[0m`).join('\n') + '\n\n';
    let tree!: ReturnType<typeof create>;
    act(() => { tree = create(<WeavePlayOutputs outputs={[{ kind: 'terminal', node: 'build', title: 'cmd', body }]} />); });
    const shown = () => text(oneEl(tree.root, 'weave.play.output.terminal')).split('\n');
    expect(shown()).toHaveLength(20);
    expect(shown()[0]).toBe('row 5');
    expect(shown().join('')).not.toContain('\u001b');
    const toggle = oneEl(tree.root, 'weave.play.output.terminal.full');
    expect(text(toggle)).toBe('All');
    act(() => { toggle.props.onClick(); });
    expect(shown()).toHaveLength(25);
    expect(shown()[0]).toBe('row 1');
    expect(shown().slice(-3)).toEqual(['row 23', '', '']);
    expect(text(toggle)).toBe('Last 20 lines');
    act(() => { toggle.props.onClick(); });
    expect(shown()).toHaveLength(20);
    act(() => tree.unmount());
    act(() => { tree = create(<WeavePlayOutputs outputs={[{ kind: 'terminal', node: 'build', title: 'cmd', body: '\u001b[0m\n' }]} />); });
    expect(text(oneEl(tree.root, 'weave.play.output.terminal'))).toBe('No output');
    expect(byEl(tree.root, 'weave.play.output.terminal.full')).toHaveLength(0);
    act(() => tree.unmount());
  });
});
