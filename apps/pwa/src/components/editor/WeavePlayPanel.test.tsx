import { describe, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { WeavePlayOutputs } from './WeavePlayPanel';
import { FAKE_GRAPH } from './weave-play-fake';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, change, click, mount, oneEl, text } from './weave-play-test-harness';

describe('WEAVE-PLAY-CANVAS result panel', () => {
  test('output widget: web is a script-less sandbox iframe, terminal a pre, message a bubble; tabs switch', async () => {
    const door = fakePlayDoor(1);
    const { tree, root } = await mount(door);
    await click(oneEl(root, 'weave.play.run'));
    const frame = oneEl(root, 'weave.play.output.web');
    expect(frame.type).toBe('iframe');
    expect(frame.props.sandbox).toBe('');
    expect(frame.props.srcDoc).toContain('<h1>Release notes</h1>');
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
});
