import { expect, test } from 'bun:test';
import { GitWorld } from '../smart-merge/fixture.js';
import { landOverlap, mainOverlap } from './index.js';

const deleted = 'src/removed.ts';
const mainFile = 'src/main-change.ts';

function fixture(shared: boolean) {
  const w = new GitWorld({
    [deleted]: 'export const removed = 1;\n',
    [mainFile]: 'export const main = 1;\n',
    'src/consumer.ts': shared ? "import { removed } from './removed'; import { main } from './main-change'; export { removed, main };\n" : 'export const unrelated = 1;\n',
  });
  w.checkout('topic', 'main');
  w.a(['rm', '-q', deleted]);
  const head = w.commit('delete source');
  w.a(['push', '-q', 'origin', 'topic']);
  w.onMain({ [mainFile]: 'export const main = 2;\n' });
  w.l(['fetch', '-q', 'origin']);
  return { w, head };
}

test('a deleted source and disjoint main change are measured, repeatedly', () => {
  const { w, head } = fixture(false);
  try {
    for (let i = 0; i < 2; i++) expect(mainOverlap(w.landRun, head, 'origin/main')).toMatchObject({ paths: [], types: [], verdict: 'disjoint' });
  } finally { w.dispose(); }
});

test('a deleted source still exposes an importer shared with main', () => {
  const { w, head } = fixture(true);
  try {
    expect(mainOverlap(w.landRun, head, 'origin/main')).toMatchObject({ paths: [], types: ['src/consumer.ts'] });
  } finally { w.dispose(); }
});

test('a source absent from both trees and a failed git read remain unmeasured', () => {
  const { w, head } = fixture(false);
  try {
    w.a(['checkout', '-q', 'main']);
    w.a(['rm', '-q', deleted]);
    w.commit('also delete on main');
    w.a(['push', '-q', 'origin', 'main']);
    w.l(['fetch', '-q', 'origin']);
    expect(mainOverlap(w.landRun, head, 'origin/main')).toMatchObject({ types: null });
    expect(mainOverlap(() => ({ status: 1, stdout: '' }), head, 'origin/main')).toBeNull();
  } finally { w.dispose(); }
});

test('explicit source roots are included in the graph overlay', () => {
  const w = new GitWorld({
    'src/root-files/root.ts': 'export type Root = { value: number };\n',
    'src/root-files/consumer.ts': "import type { Root } from './root.js'; import { changed } from './main-change.js'; export const use = (x: Root) => x.value + changed;\n",
    'src/root-files/main-change.ts': 'export const changed = 1;\n',
    'src/own.ts': 'export const own = 1;\n',
  });
  try {
    const head = w.onBranch('topic', { 'src/own.ts': 'export const own = 2;\n' }, 'topic', 'main');
    const main = w.onBranch('main-change', { 'src/root-files/main-change.ts': 'export const changed = 2;\n' }, 'main-change', 'main');
    w.l(['fetch', '-q', 'origin']);
    expect(landOverlap(
      { files: ['src/own.ts'], roots: ['src/root-files/root.ts'], head },
      { files: ['src/root-files/main-change.ts'], head: main },
      w.landRun,
    )).toMatchObject({ types: ['src/root-files/consumer.ts'], verdict: 'overlapping' });
  } finally { w.dispose(); }
});
