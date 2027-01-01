import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { madeUp } from '../../../../../src/ux-sim/sim-world/design/docs-made-up-set';
import { addSticky, listStickies, recolourStickies } from './board-sticky';
import { read } from './design-docs-client';

const path = 'docs/ideas.board.excalidraw';
const empty = JSON.stringify({ type: 'excalidraw', version: 2, elements: [], appState: {}, files: {} });

test('a board note is saved with its author and bound text', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sticky-'));
  try {
    const client = madeUp(folder, { [path]: empty });
    await addSticky(client, path, '결제는 나중에', 'Mina');
    const saved = await read(client, path);
    if (!saved.ok || !saved.text) throw new Error('board was not read');
    const elements = JSON.parse(saved.text).elements;
    const box = elements.find((one: { type: string }) => one.type === 'rectangle');
    const text = elements.find((one: { type: string }) => one.type === 'text');
    expect(box.customData.elanous.kind).toBe('sticky');
    expect(box.customData.elanous.by).toBe('Mina');
    expect(typeof box.customData.elanous.at).toBe('string');
    expect(text.text).toBe('결제는 나중에');
    expect(text.containerId).toBe(box.id);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a failed read is not an empty board and an oversized note is not truncated', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sticky-'));
  try {
    const client = madeUp(folder, { [path]: empty });
    await expect(listStickies(client, 'docs/missing.board.excalidraw')).rejects.toThrow();
    await expect(addSticky(client, path, '가'.repeat(401), 'Mina')).rejects.toThrow('invalid-input'); // source: src/design/docs/excalidraw-ops.ts
    const saved = await read(client, path);
    if (!saved.ok || !saved.text) throw new Error('board was not read');
    expect(JSON.parse(saved.text).elements).toEqual([]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a concurrent board change is not overwritten', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sticky-'));
  try {
    const base = madeUp(folder, { [path]: empty });
    const other = JSON.stringify({ type: 'excalidraw', elements: [], appState: { viewBackgroundColor: '#eeeeee' }, files: {} });
    const client = { fetchResponse: async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') base.put(path, other);
      return base.fetchResponse(url, init);
    } };
    await expect(addSticky(client, path, 'mine', 'Mina')).rejects.toThrow('changed');
    const after = await read(base, path);
    if (!after.ok) throw new Error('board was not read');
    expect(after.text).toBe(other);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('only selected sticky rectangles are recoloured', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sticky-'));
  try {
    const client = madeUp(folder, { [path]: empty });
    for (const text of ['one', 'two', 'three', 'four']) await addSticky(client, path, text, 'Mina');
    const before = await read(client, path);
    if (!before.ok || !before.text) throw new Error('board was not read');
    const boxes = JSON.parse(before.text).elements.filter((one: { type: string }) => one.type === 'rectangle');
    await recolourStickies(client, path, boxes.slice(0, 3).map((one: { id: string }) => one.id), '#a5d8ff');
    const after = await read(client, path);
    if (!after.ok || !after.text) throw new Error('board was not read');
    const colours = JSON.parse(after.text).elements.filter((one: { type: string }) => one.type === 'rectangle').map((one: { backgroundColor: string }) => one.backgroundColor);
    expect(colours).toEqual(['#a5d8ff', '#a5d8ff', '#a5d8ff', boxes[3].backgroundColor]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
