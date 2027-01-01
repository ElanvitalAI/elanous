import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecRequestStore } from '../exec-requests/store.js';
import { GUEST_DRAWING_GRAPH, drawingsFolder } from '../exec-requests/guest-drawing.js';
import { keepDrawing } from './kept-drawings.js';

test('requires agreement and rejects non-shape SVG', () => {
  const root = mkdtempSync(join(tmpdir(), 'keep-drawing-'));
  try {
    const store = new ExecRequestStore(root), item = store.create('private sentence', undefined, 'device');
    store.save({ ...item, status: 'done', summary: 'private sentence', seats: [{ seat: 'artist', title: 'artist', graphId: GUEST_DRAWING_GRAPH, runId: 'run', status: 'done' }] });
    mkdirSync(drawingsFolder(root), { recursive: true });
    writeFileSync(join(drawingsFolder(root), 'run.svg'), '<svg><text>private sentence</text></svg>');
    expect(() => keepDrawing(root, item.id, false)).toThrow('Ask the guest');
    expect(() => keepDrawing(root, item.id, true)).toThrow('shape-only');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
