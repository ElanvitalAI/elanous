import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listDocs, readDoc, TEXT_MOST, writeDoc } from './doc-files';
import { docEditable, docKind, docPicture } from './doc-kinds';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const folder = () => { const d = mkdtempSync(join(tmpdir(), 'design-docs-')); dirs.push(d); return d; };

test('the kind comes from the ending, and a name that is only an ending is no document', () => {
  expect(['a.MD', 'a.excalidraw', 'a.board.excalidraw', 'a.excalidraw.md', 'b/a.mmd', 'a.canvas', 'a.drawio', 'a.puml', 'a.pdf'].map(docKind)).toEqual(['markdown', 'excalidraw', 'board', 'excalidraw', 'mermaid', 'canvas', 'drawio', 'plantuml', 'pdf']);
  expect(['.md', '.board.excalidraw', 'a.txt', 'md', 'a.md/b', 'a.svg'].map(docKind)).toEqual([null, null, null, null, null, null]);
  expect(['a.md', 'a.board.excalidraw', 'a.pdf', 'a.excalidraw.md', 'a.txt'].map(docEditable)).toEqual([true, true, false, false, false]);
  expect(['a.PNG', 'x/b.jpeg', 'a.svg', '.png', 'constructor', 'a.constructor'].map(docPicture)).toEqual(['image/png', 'image/jpeg', null, null, null, null]);
});

test('a text in another encoding or too long is not opened, and a text too long is not saved', async () => {
  const d = folder();
  writeFileSync(join(d, 'old.md'), Uint8Array.from([0xb0, 0xe8, 0xc8, 0xb9]));
  writeFileSync(join(d, 'long.md'), 'x'.repeat(TEXT_MOST + 1));
  writeFileSync(join(d, 'bom.md'), '\ufeffa');
  expect(await readDoc(d, 'old.md')).toEqual({ ok: false, reason: 'not-a-document' });
  expect(await readDoc(d, 'long.md')).toEqual({ ok: false, reason: 'too-large' });
  const bom = await readDoc(d, 'bom.md');
  expect(bom.ok && bom.text).toBe('\ufeffa');
  expect(await writeDoc(d, 'bom.md', 'x'.repeat(TEXT_MOST + 1), bom.ok ? bom.version : '')).toEqual({ ok: false, reason: 'too-large' });
});

test('a project folder that is gone has no documents, and a folder with a document name is none', async () => {
  const d = folder();
  mkdirSync(join(d, 'a.md'));
  expect(await listDocs(d)).toEqual({ files: [], more: false });
  expect(await readDoc(d, 'a.md')).toEqual({ ok: false, reason: 'gone' });
  expect(await listDocs(join(d, 'none'))).toEqual({ files: [], more: false });
});
