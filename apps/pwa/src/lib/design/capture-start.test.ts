import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { createDesignStore } from '../../../../../src/design/design-store';
import { handleDesignBoards } from '../../../../../src/nexus/api/design-boards';
import { startFromPicture } from './capture-start';

const kept = globalThis.FileReader, folders: string[] = [];
afterEach(() => { globalThis.FileReader = kept; for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true }); });

test('a photographed window is the first screen of a new document; a text file makes none', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'design-capture-')); folders.push(folder);
  globalThis.FileReader = class { result = ''; onload: (() => void) | null = null; readAsDataURL(file: Blob) { void file.arrayBuffer().then((b) => { this.result = `data:image/png;base64,${Buffer.from(b).toString('base64')}`; this.onload?.(); }); } } as never;
  const client = { fetchResponse: async (path: string, init?: RequestInit) => handleDesignBoards(new Request(`http://x${path}`, init), path.split('?')[0]!, { resolveRepository: () => ({ repoRoot: folder, repoSource: 'project' }) }) };
  const png = await sharp({ create: { width: 2880, height: 1800, channels: 3, background: '#1f6f5c' } }).png().toBuffer();
  const made = await startFromPicture(client as never, new File([new Uint8Array(png)], '우리 창.png', { type: 'image/png' }), '우리 창');
  const board = createDesignStore({ projectRoot: folder }).loadBoard(made.id)!;
  expect(board.frames.map((f) => [f.width, f.height, f.layers.map((l) => [l.kind, l.at!.w, l.at!.h])])).toEqual([[1440, 900, [['image', 1440, 900]]]]);
  await expect(startFromPicture(client as never, new File(['a'], 'a.txt', { type: 'text/plain' }), 'a')).rejects.toThrow('not a supported picture');
  expect(createDesignStore({ projectRoot: folder }).listBoards()).toHaveLength(1);
});
