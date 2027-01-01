import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignStore } from '../../../../../src/design/design-store';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { startDrawing, takeFirstWish } from './first-wish';

const shelf = () => { const all = new Map<string, string>(); return { all, getItem: (k: string) => all.get(k) ?? null, setItem: (k: string, v: string) => { all.set(k, v); }, removeItem: (k: string) => { all.delete(k); } }; };

test('«Start» makes an empty document and hands the words to its board, once', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'first-wish-')), kept = shelf();
  try {
    const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, reason: null }) }) };
    const made = await startDrawing(client as never, '빵집', ' 빵집 휴대폰 첫 화면 ', kept);
    if (!made.ok) throw new Error(made.reason);
    expect(made.href).toContain(`board=${made.id}`);
    expect(made.href).not.toContain('휴대폰');
    expect(createDesignStore({ projectRoot: folder }).loadBoard(made.id)!.frames).toEqual([]);
    expect(takeFirstWish(made.id, kept)).toBe('빵집 휴대폰 첫 화면');
    expect(takeFirstWish(made.id, kept)).toBe('');
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

test('a page that may keep nothing opens the board all the same', () => {
  const shut = { getItem: () => { throw new Error('shut'); }, setItem: () => { throw new Error('shut'); }, removeItem: () => {} };
  expect(takeFirstWish('b', shut)).toBe('');
});
