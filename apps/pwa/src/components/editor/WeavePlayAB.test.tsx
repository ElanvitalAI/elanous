import { expect, test } from 'bun:test';
import { act } from 'react-test-renderer';
import { fakePlayDoor } from './weave-play-fake';
import { byEl, change, click, ctx, Harness, mount, oneEl, text, unmount } from './weave-play-test-harness';

test('A/B records a refusal alongside the other result, then a normal Play clears the comparison', async () => {
  const door = fakePlayDoor(1);
  const play = door.client.playWeave;
  door.client.playWeave = async (id, request) => request.set === '기본'
    ? { ok: false, error: 'Assumption unavailable' } : play(id, request);
  const { tree, root } = await mount(door);
  try {
    await click(oneEl(root, 'weave.play.ab.run'));
    const card = text(oneEl(root, 'weave.play.ab.card'));
    expect(card).toContain('Assumption unavailable');
    expect(card).toContain('needs-human');
    expect(card).toContain('Review assumptions and retry');
    await click(oneEl(root, 'weave.play.run'));
    expect(byEl(root, 'weave.play.ab.card')).toHaveLength(0);
  } finally { unmount(tree); }
});

test('B selector chooses a distinct set and A/B is unavailable with only one set', async () => {
  const door = fakePlayDoor(1);
  const doc = await door.client.getWeavePlayAssumptions('graph');
  door.client.getWeavePlayAssumptions = async () => ({ ...doc, sets: [...doc.sets, { name: 'Third' }] });
  const { tree, root } = await mount(door);
  try {
    await change(oneEl(root, 'weave.play.ab.set'), 'Third');
    await click(oneEl(root, 'weave.play.ab.run'));
    expect(door.requests.map(r => r.set)).toEqual(['기본', 'Third']);
  } finally { unmount(tree); }
  door.client.getWeavePlayAssumptions = async () => ({ ...doc, sets: [doc.sets[0]!] });
  const single = await mount(door);
  try { expect(oneEl(single.root, 'weave.play.ab.run').props.disabled).toBe(true); }
  finally { unmount(single.tree); }
});

test('leaving the graph during A prevents B from starting and discards the comparison', async () => {
  const door = fakePlayDoor(1);
  const play = door.client.playWeave;
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  door.client.playWeave = async (id, request) => { entered(); await gate; return play(id, request); };
  const { tree, root, seen } = await mount(door);
  try {
    await act(async () => { oneEl(root, 'weave.play.ab.run').props.onClick(); await started; });
    expect(oneEl(root, 'weave.play.run').props.disabled).toBe(true);
    await act(async () => { tree.update(<Harness door={door} context={ctx({ graphId: 'other' })} seen={seen} />); });
    await act(async () => { release(); await gate; });
    expect(door.requests.map(r => r.set)).toEqual(['기본']);
    expect(byEl(root, 'weave.play.ab.card')).toHaveLength(0);
  } finally { release(); unmount(tree); }
});
