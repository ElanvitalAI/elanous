import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { SameChats, foldSame } from './same-chats';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
afterEach(async () => { if (tree) await act(async () => tree!.unmount()); tree = undefined; });

const now = Date.UTC(2026, 11, 30), row = (id: string, name: string, days: number, project = '') => ({ id, name, project, lastTurnAt: new Date(now - days * 86_400_000).toISOString() });
const fold = (rows: ReturnType<typeof row>[]) => foldSame(rows, (one) => `${one.project}/${one.name}`, now).map((one) => 'id' in one ? one.id : one.map((each) => each.id));

test('three chats of one name and one project, all older than a day, stand in one line where the newest stood', () => {
  expect(fold([row('new', '저녁', 0.1), row('a', '시안', 2), row('x', '이사', 2), row('b', '시안', 3), row('c', '시안', 4)])).toEqual(['new', ['a', 'b', 'c'], 'x']);
});

test('two of them, one of today, or another project: every chat keeps its own line', () => {
  expect(fold([row('a', '시안', 2), row('b', '시안', 3)])).toEqual(['a', 'b']);
  expect(fold([row('a', '시안', 0.5), row('b', '시안', 3), row('c', '시안', 4)])).toEqual(['a', 'b', 'c']);
  expect(fold([row('a', '시안', 2, 'garden'), row('b', '시안', 3), row('c', '시안', 4)])).toEqual(['a', 'b', 'c']);
});

test('a press opens and closes the line; the chat on the screen holds it open', async () => {
  const line = (held: boolean) => <SameChats name="시안" count={3} held={held} small={false}><li>one of them</li></SameChats>;
  await act(async () => { tree = create(line(false)); });
  const button = () => tree!.root.findByType('button'), shown = () => JSON.stringify(tree!.toJSON()).includes('one of them');
  expect([button().props['aria-expanded'], shown()]).toEqual([false, false]);
  await act(async () => button().props.onClick());
  expect([button().props['aria-expanded'], shown()]).toEqual([true, true]);
  await act(async () => button().props.onClick());
  expect(shown()).toBe(false);
  await act(async () => tree!.unmount()); await act(async () => { tree = create(line(true)); });
  expect(shown()).toBe(true);
});
