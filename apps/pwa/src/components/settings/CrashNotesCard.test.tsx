import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { CrashNotesCard } from './CrashNotesCard';

type Tree = ReturnType<typeof create>;
async function shown(door: object | undefined, look: (tree: Tree) => Promise<void> | void): Promise<void> {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: { elanousCrashNotes: door }, configurable: true, writable: true });
  let tree!: Tree;
  try {
    await act(async () => { tree = create(createElement(CrashNotesCard)); });
    await look(tree);
  } finally {
    await act(async () => { tree?.unmount(); });
    if (before) Object.defineProperty(globalThis, 'window', before); else delete (globalThis as { window?: unknown }).window;
  }
}
const press = (tree: Tree, name: string) => act(async () => { tree.root.findAll((node) => node.type === 'button' && node.children.join('') === name)[0]!.props.onClick(); });
const text = (tree: Tree) => JSON.stringify(tree.toJSON());

test('a browser and an older app show no card', () => shown(undefined, (tree) => { expect(tree.toJSON()).toBeNull(); }));

test('nothing kept: no buttons', () => shown({ state: async () => ({ count: 0, last: null }) }, (tree) => {
  expect(text(tree)).toContain('No sudden end is recorded.');
  expect(tree.root.findAll((node) => node.type === 'button')).toHaveLength(0);
}));

test('open and delete are one press each; a folder that does not open says so', () => shown({
  state: async () => ({ count: 2, last: 1_800_000_000_000 }), open: async () => false, clear: async () => ({ count: 0, last: null }),
}, async (tree) => {
  expect(text(tree)).toContain('2 kept, the last one from ');
  await press(tree, 'Open the folder');
  expect(text(tree)).toContain('The folder could not be opened.');
  await press(tree, 'Delete the records');
  expect(text(tree)).toContain('No sudden end is recorded.');
  expect(text(tree)).not.toContain('could not be opened');
}));
