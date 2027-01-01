import { expect, test } from 'bun:test';
import { docEditable, docKind } from './doc-kinds.js';
import { LANES, laneOf } from './doc-map.js';
import { newDocument } from './doc-new.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('board suffix takes precedence without changing plain Excalidraw drawings', () => {
  expect(docKind('docs/ideas.board.excalidraw')).toBe('board');
  expect(docKind('docs/IDEAS.BOARD.EXCALIDRAW')).toBe('board');
  expect(docKind('docs/ideas.excalidraw')).toBe('excalidraw');
  expect(docKind('docs/ideas.excalidraw.md')).toBe('excalidraw');
  expect(docKind('docs/.board.excalidraw')).toBeNull();
  expect(docEditable('docs/ideas.board.excalidraw')).toBe(true);
  expect(docEditable('docs/ideas.excalidraw')).toBe(true);
  expect(docEditable('docs/ideas.excalidraw.md')).toBe(false);
});

test('board creation and map metadata remain distinct from drawings', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'doc-kind-'));
  try {
    const board = await newDocument(folder, 'board', 'ideas', 'ko');
    const drawing = await newDocument(folder, 'drawing', 'sketch', 'ko');
    expect(board).toMatchObject({ ok: true, path: 'docs/ideas.board.excalidraw' });
    expect(drawing).toMatchObject({ ok: true, path: 'docs/sketch.excalidraw' });
    expect(JSON.parse(await readFile(join(folder, 'docs/ideas.board.excalidraw'), 'utf8'))).toMatchObject({ type: 'excalidraw', elements: [] });
    expect(laneOf('docs/ideas.board.excalidraw', undefined)).toBe('thinking');
    expect(laneOf('docs/sketch.excalidraw', undefined)).toBe('other');
    expect(LANES[0]).toEqual(['thinking', '생각']);
    expect(LANES[1]?.[0]).toBe('requirements');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
