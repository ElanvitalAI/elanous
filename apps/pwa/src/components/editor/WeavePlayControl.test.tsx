import { describe, expect, test } from 'bun:test';
import { act } from 'react-test-renderer';
import { playBlockedReason } from './WeavePlayControl';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, change, click, ctx, Harness, mount, oneEl, text } from './weave-play-test-harness';

describe('WEAVE-PLAY-CANVAS toolbar', () => {
  test('a draft may Play (the canvas sends what is drawn); no id or failing validation may not', () => {
    expect(playBlockedReason(ctx({ saved: false }))).toBeNull();
    expect(playBlockedReason(ctx({ graphId: '' }))).toContain('그래프 id');
    expect(playBlockedReason(ctx({ valid: false }))).toContain('검증');
  });

  test('loads the sets, shows the sim ⊕ 0원 chips, ▶ colours the canvas through onStatus', async () => {
    const door = fakePlayDoor(1);
    const { tree, root, seen } = await mount(door);
    expect(oneEl(root, 'weave.play.set').findAllByType('option').map((o) => o.props.value)).toEqual(['기본', '거절']);
    expect(text(oneEl(root, 'weave.play.universe'))).toBe('sim');
    expect(text(oneEl(root, 'weave.play.cost'))).toBe('0원');
    expect(byEl(root, 'weave.play.from')).toHaveLength(0);
    await click(oneEl(root, 'weave.play.run'));
    expect(door.requests).toEqual([{ universe: 'sim', set: '기본', yaml: 'draft-yaml' }]);
    expect(seen.at(-1)).toEqual({ intake: 'done', draft: 'done', review: 'done', publish: 'done' });
    expect(text(oneEl(root, 'weave.play.status'))).toBe('플레이 · sim · 기본 · 끝남 · 노드 4 · 0원');
    act(() => tree.unmount());
  });

  test('picking a node shows ⏭ / ⏸ — ⏭ sends `from` with the last Play as upstream source', async () => {
    const door = fakePlayDoor(2);
    const { tree, root } = await mount(door, ctx({ saved: false }));
    await click(oneEl(root, 'weave.play.run'));
    await change(oneEl(root, 'weave.play.target'), 'review');
    await click(oneEl(root, 'weave.play.from'));
    expect(door.requests.at(-1)).toEqual({ universe: 'sim', set: '기본', yaml: 'draft-yaml', from: 'review', recordedPlayId: 'play-2-1' });
    await click(oneEl(root, 'weave.play.stop-before'));
    expect(door.requests.at(-1)).toEqual({ universe: 'sim', set: '기본', yaml: 'draft-yaml', stopBefore: 'review' });
    act(() => tree.unmount());
  });

  test('switching the set plays the other exit', async () => {
    const door = fakePlayDoor(3);
    const { tree, root, seen } = await mount(door);
    await change(oneEl(root, 'weave.play.set'), '거절');
    await click(oneEl(root, 'weave.play.run'));
    expect(door.requests.at(-1)?.set).toBe('거절');
    expect(seen.at(-1)).toMatchObject({ review: 'failed', escalate: 'awaiting_approval' });
    expect(text(oneEl(root, 'weave.play.status'))).toContain('사람 확인 대기');
    act(() => tree.unmount());
  });

  test('a Play still in flight when the user opens another graph neither paints nor overwrites the new graph', async () => {
    const door = fakePlayDoor(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = { ...door, client: { ...door.client, playWeave: async (id: string, body: Parameters<typeof door.client.playWeave>[1]) => { await gate; return door.client.playWeave(id, body); } } };
    const { tree, root, seen } = await mount(slow);
    await act(async () => { oneEl(root, 'weave.play.run').props.onClick(); await Bun.sleep(1); });
    expect(text(oneEl(root, 'weave.play.status'))).toContain('도는 중');
    const other = ctx({ graphId: 'other-graph' });
    await act(async () => { tree.update(<Harness door={slow} context={other} seen={seen} />); await Bun.sleep(1); });
    const before = seen.length;
    await act(async () => { release(); await Bun.sleep(5); });
    expect(seen.slice(before).filter(Boolean)).toEqual([]);
    expect(byEl(root, 'weave.play.status')).toHaveLength(0);
    expect(byEl(root, 'weave.play.panel')).toHaveLength(0);
    act(() => tree.unmount());
  });

  test('A → B → A: a Play answer from the first visit of A is dropped on the second visit', async () => {
    const door = fakePlayDoor(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = { ...door, client: { ...door.client, playWeave: async (id: string, body: Parameters<typeof door.client.playWeave>[1]) => { await gate; return door.client.playWeave(id, body); } } };
    const { tree, root, seen } = await mount(slow);
    await act(async () => { oneEl(root, 'weave.play.run').props.onClick(); await Bun.sleep(1); });
    await act(async () => { tree.update(<Harness door={slow} context={ctx({ graphId: 'other-graph' })} seen={seen} />); await Bun.sleep(1); });
    await act(async () => { tree.update(<Harness door={slow} context={ctx()} seen={seen} />); await Bun.sleep(1); });
    const before = seen.length;
    await act(async () => { release(); await Bun.sleep(5); });
    expect(seen.slice(before).filter(Boolean)).toEqual([]);
    expect(byEl(root, 'weave.play.status')).toHaveLength(0);
    act(() => tree.unmount());
  });

  test('an edge row answer that lands after the user left the graph is dropped', async () => {
    const door = fakePlayDoor(1);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = { ...door, client: { ...door.client, getWeavePlay: async (id: string, playId: string) => { await gate; return door.client.getWeavePlay(id, playId); } } };
    const { tree, root, seen } = await mount(slow);
    await click(oneEl(root, 'weave.play.edges.run'));
    await act(async () => { byEl(root, 'weave.play.edge-row')[0]!.props.onClick(); await Bun.sleep(1); });
    await act(async () => { tree.update(<Harness door={slow} context={ctx({ graphId: 'other-graph' })} seen={seen} />); await Bun.sleep(1); });
    const before = seen.length;
    await act(async () => { release(); await Bun.sleep(5); });
    expect(seen.slice(before).filter(Boolean)).toEqual([]);
    act(() => tree.unmount());
  });
});
