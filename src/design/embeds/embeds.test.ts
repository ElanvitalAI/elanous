// DESIGN-EMBEDS — a document that stands on a board, over the real board door and real files.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../nexus/api/design-boards.js';
import { applyCanvasOps } from '../canvas-ops.js';
import { createDesignBoard, validateDesignBoard, type DesignBoard, type DesignLayer } from '../design-model.js';
import { createDesignStore } from '../design-store.js';
import { handleDesignDocs } from '../../nexus/api/design-docs.js';
import { takeEmbedsAlong } from './embed-files.js';
import { embedData, embedOf, NO_STILL } from './embed-ref.js';
import { markdownStill, picturesOf } from './markdown-still.js';
import { pdfStill } from './pdf-still.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const AT = '2026-12-31T00:00:00.000Z', SECRET = 'MARKER-only-in-the-file';

function desk(more: Partial<DesignBoardsRouteDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'design-embeds-')); roots.push(root);
  const store = createDesignStore({ projectRoot: root });
  store.saveBoard(applyCanvasOps(createDesignBoard({ id: 'b', projectId: 'p', title: 'B', updatedAt: AT }), [{ op: 'add-frame', id: 'f', title: 'F', width: 1200, height: 800 }], AT).board);
  const deps = { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' as const }), now: () => AT, ...more };
  const say = async (body: unknown, extra: Partial<DesignBoardsRouteDeps> = {}) => {
    const answer = await handleDesignBoards(new Request('http://x/v1/design/boards/b', { method: 'POST', body: JSON.stringify(body) }), '/v1/design/boards/b', { ...deps, ...extra });
    return { status: answer.status, body: await answer.json() as Record<string, unknown> & { board: DesignBoard; why?: string } };
  };
  const look = async (extra: Partial<DesignBoardsRouteDeps> = {}) => (await (await handleDesignBoards(new Request('http://x/v1/design/boards/b'), '/v1/design/boards/b', { ...deps, ...extra })).json() as { board: DesignBoard }).board;
  const ops = (...steps: unknown[]) => say({ action: 'canvas-ops', ops: steps });
  const doc = (path: string, text: string | Uint8Array): void => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
  return { root, store, say, look, ops, doc };
}
const layerOf = (board: DesignBoard, id: string): DesignLayer => board.frames.flatMap((f) => f.layers).find((l) => l.id === id)!;

test('the reference is a small picture that says where the document lies, and nothing else is one', () => {
  const ref = { kind: 'markdown', path: 'docs/봄 여행.md', seen: 'a'.repeat(64), w: 440, h: 560 } as const, data = embedData(ref);
  expect(embedOf({ kind: 'image', imageData: data })).toEqual(ref);
  expect(embedOf({ kind: 'text', imageData: data })).toBeNull();
  expect(embedOf({ kind: 'image', imageData: NO_STILL })).toBeNull();
  for (const path of ['../a.md', '/etc/a.md', 'docs/../../a.md', '.elanous/a.md', 'C:\\a.md', '']) expect(embedOf({ kind: 'image', imageData: embedData({ ...ref, path }) })).toBeNull();
});

test('the reference is a picture every reader opens', async () => {
  const data = embedData({ kind: 'markdown', path: 'docs/a.md', seen: '', w: 1, h: 1 });
  const { width, height } = await sharp(Buffer.from(data.split(',')[1]!, 'base64')).png().toBuffer({ resolveWithObject: true }).then((r) => r.info);
  expect([width, height]).toEqual([1, 1]);
});

test('a text becomes a file of the project; the board holds its picture and never its words', async () => {
  const d = desk(), made = await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', name: '계획.md', text: `# 계획\n\n${SECRET}\n` } });
  expect(made.status).toBe(200);
  expect(readFileSync(join(d.root, 'docs/embeds/계획.md'), 'utf8')).toContain(SECRET);
  const one = layerOf(made.body.board, 'one'), ref = embedOf(one)!;
  expect([one.kind, one.name, ref.path, ref.seen.length, one.imageSrc === NO_STILL]).toEqual(['image', '계획', 'docs/embeds/계획.md', 64, false]);
  const kept = readFileSync(join(d.root, '.elanous/design/boards/b.json'), 'utf8');
  expect(kept.includes(SECRET) || kept.includes(Buffer.from(SECRET).toString('base64').slice(0, 24))).toBe(false);
  expect(validateDesignBoard(JSON.parse(kept)).ok).toBe(true);
});

test('the same name twice: the same text is one file, another text is a second file', async () => {
  const d = desk(), put = (text: string) => d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', name: 'a', text } });
  await put('one'); await put('one'); await put('two');
  expect(readdirSync(join(d.root, 'docs/embeds')).sort()).toEqual(['a-2.md', 'a.md']);
});

test('the picture follows the file, without a step to undo; one undo takes the part away', async () => {
  const d = desk(); d.doc('docs/plan.md', '# One\n');
  const first = layerOf((await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } })).body.board, 'one');
  d.doc('docs/plan.md', '# Another one\n');
  const second = layerOf(await d.look(), 'one');
  expect(second.imageSrc === first.imageSrc).toBe(false);
  expect(embedOf(second)!.seen === embedOf(first)!.seen).toBe(false);
  await d.ops({ op: 'set-layer', frame: 'f', layer: 'one', at: { w: 300, h: 200 } });
  expect([embedOf(layerOf(await d.look(), 'one'))!.w, embedOf(layerOf(await d.look(), 'one'))!.h]).toEqual([300, 200]);
  const back = layerOf((await d.say({ action: 'undo' })).body.board, 'one');
  expect([embedOf(back)!.w, back.imageSrc]).toEqual([embedOf(second)!.w, second.imageSrc]); // the size of before, the words of now
  expect((await d.say({ action: 'undo' })).body.board.frames[0]!.layers).toEqual([]);
});

test('without the file the last picture stays', async () => {
  const d = desk(); d.doc('docs/plan.md', '# One\n');
  const was = layerOf((await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } })).body.board, 'one');
  rmSync(join(d.root, 'docs/plan.md'));
  await d.ops({ op: 'set-layer', frame: 'f', layer: 'one', at: { w: 300 } });
  expect(layerOf(await d.look(), 'one').imageSrc).toBe(was.imageSrc);
});

test('a board from another computer keeps its picture where the file here says something else', async () => {
  const d = desk(), there = desk();
  there.doc('docs/plan.md', '# There\n'); d.doc('docs/plan.md', '# Here\n');
  const board = (await there.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } })).body.board, { revision: _r, ...sent } = board as DesignBoard & { revision?: string };
  d.store.saveBoard(sent as DesignBoard);
  expect(layerOf(await d.look(), 'one').imageSrc).toBe(layerOf(board, 'one').imageSrc);
  const now = layerOf((await d.ops({ op: 'set-embed', frame: 'f', layer: 'one', doc: 'docs/plan.md' })).body.board, 'one'); // the person asked for the one here
  expect(now.imageSrc === layerOf(board, 'one').imageSrc).toBe(false);
});

test('refused before anything changes: outside the project, a link, a hidden or key-named file, another kind, too large', async () => {
  const d = desk(); d.doc('docs/plan.md', '# One\n'); d.doc('docs/picture.png', 'x'); d.doc('.env', 'x'); d.doc('docs/api-key.md', 'x');
  const outside = join(tmpdir(), `outside-${Date.now()}.md`); roots.push(outside); writeFileSync(outside, SECRET);
  symlinkSync(outside, join(d.root, 'docs/link.md'));
  const before = readFileSync(join(d.root, '.elanous/design/boards/b.json'), 'utf8');
  for (const doc of ['../a.md', 'docs/../../a.md', outside, 'docs/link.md', '.env', 'docs/api-key.md', 'docs/picture.png', 'docs/none.md'])
    expect([doc, (await d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', doc } })).status]).toEqual([doc, 422]);
  expect((await d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', name: 'big', text: 'x'.repeat(1024 * 1024 + 1) } })).status).toBe(422);
  expect((await d.ops({ op: 'add-embed', frame: 'none', embed: { kind: 'markdown', name: 'a', text: 'a' } })).status).toBe(422);
  expect(readFileSync(join(d.root, '.elanous/design/boards/b.json'), 'utf8')).toBe(before);
  expect(existsSync(join(d.root, 'docs/embeds'))).toBe(false);
});

test('a name from outside never leaves the folder', async () => {
  const d = desk();
  await d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', name: '../../../evil', text: 'a' } });
  await d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', name: '..', text: 'b' } });
  expect(readdirSync(join(d.root, 'docs/embeds')).sort()).toEqual(['evil.md', 'note.md']);
});

test('docs that is a link is not written through', async () => {
  const d = desk(), other = mkdtempSync(join(tmpdir(), 'design-embeds-other-')); roots.push(other);
  symlinkSync(other, join(d.root, 'docs'));
  expect((await d.ops({ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', name: 'a', text: 'a' } })).status).toBe(422);
  expect(readdirSync(other)).toEqual([]);
});

test('set-embed writes the file, keeps its earlier version and adds no step to the board', async () => {
  const d = desk(); d.doc('docs/plan.md', '# One\n');
  const was = layerOf((await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } })).body.board, 'one');
  const now = await d.ops({ op: 'set-embed', frame: 'f', layer: 'one', text: '# Two\n' });
  expect([now.status, readFileSync(join(d.root, 'docs/plan.md'), 'utf8'), layerOf(now.body.board, 'one').imageSrc === was.imageSrc]).toEqual([200, '# Two\n', false]);
  expect((await d.say({ action: 'undo' })).body.board.frames[0]!.layers).toEqual([]);
});

test('by the outside door: it says which document of docs/ stands there, and none is put or exchanged', async () => {
  const d = desk(), open = { embeds: 'open' } as const; d.doc('docs/plan.md', `# One\n\n${SECRET}`); d.doc('notes.md', '# Two');
  await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } }, { op: 'add-embed', frame: 'f', id: 'two', embed: { kind: 'markdown', doc: 'notes.md' } });
  const seen = await d.look(open), was = layerOf(seen, 'one').imageSrc;
  expect([embedOf(layerOf(seen, 'one'))?.path, layerOf(seen, 'two').imageData, JSON.stringify(seen).includes(SECRET)]).toEqual(['docs/plan.md', undefined, false]);
  d.doc('docs/plan.md', '# Another\n'); // saved through the door of the documents
  expect(layerOf(await d.look(open), 'one').imageSrc === was).toBe(false);
  for (const op of [{ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', doc: 'notes.md' } }, { op: 'set-embed', frame: 'f', layer: 'one', doc: 'notes.md' }, { op: 'set-embed', frame: 'f', layer: 'one', text: 'gone' }]) expect((await d.say({ action: 'canvas-ops', ops: [op] }, open)).status).toBe(403);
  const moved = await d.say({ action: 'canvas-ops', ops: [{ op: 'set-layer', frame: 'f', layer: 'two', at: { x: 5 } }] }, open);
  expect([moved.status, JSON.stringify(moved.body).includes('notes.md')]).toEqual([200, false]);
});

test('by a web link: the picture and nothing that names the file; no document is put or written', async () => {
  const d = desk(); d.doc('docs/plan.md', `# One\n\n${SECRET}`);
  await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md' } });
  const seen = layerOf(await d.look({ embeds: false }), 'one');
  expect([typeof seen.imageSrc, seen.imageData]).toEqual(['string', undefined]);
  expect((await d.say({ action: 'canvas-ops', ops: [{ op: 'add-embed', frame: 'f', embed: { kind: 'markdown', doc: 'docs/plan.md' } }] }, { embeds: false })).status).toBe(403);
  expect((await d.say({ action: 'canvas-ops', ops: [{ op: 'add-frame', title: 'x', layers: [{ children: [{ embed: { kind: 'markdown', doc: 'docs/plan.md' } }] }] }] }, { embeds: false })).status).toBe(403);
  expect((await d.say({ action: 'canvas-ops', ops: [{ op: 'set-embed', frame: 'f', layer: 'one', text: 'gone' }] }, { embeds: false })).status).toBe(403);
  const moved = await d.say({ action: 'canvas-ops', ops: [{ op: 'set-layer', frame: 'f', layer: 'one', at: { x: 5 } }] }, { embeds: false });
  expect(JSON.stringify(moved.body)).not.toContain('plan.md');
  expect(embedOf(layerOf(d.store.loadBoard('b')!, 'one'))!.path).toBe('docs/plan.md'); // the hand by the link took nothing away
  expect(readFileSync(join(d.root, 'docs/plan.md'), 'utf8')).toContain(SECRET);
});

test('into another project the file goes along', async () => {
  const from = desk(); from.doc('docs/plan.md', '# One\n');
  const to = desk({ projectFolder: (id) => (id === 'first' ? from.root : null) });
  const made = await to.ops({ op: 'add-layer', frame: 'f', layer: { id: 'one', embed: { kind: 'markdown', doc: 'docs/plan.md', from: 'first' } } });
  expect([made.status, embedOf(layerOf(made.body.board, 'one'))!.path, readFileSync(join(to.root, 'docs/embeds/plan.md'), 'utf8')]).toEqual([200, 'docs/embeds/plan.md', '# One\n']);
  expect((await to.ops({ op: 'add-layer', frame: 'f', layer: { embed: { kind: 'markdown', doc: 'docs/plan.md', from: 'nobody' } } })).status).toBe(422);
});

test('a copy that follows its original shows the same document', async () => {
  const d = desk(); d.doc('docs/a.md', '# A\n'); d.doc('docs/b.md', '# B\n');
  await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'markdown', doc: 'docs/a.md' } }, { op: 'make-main', frame: 'f', layer: 'one' }, { op: 'copy-layer', frame: 'f', layer: 'one', id: 'two' });
  const board = (await d.ops({ op: 'set-embed', frame: 'f', layer: 'one', doc: 'docs/b.md' })).body.board;
  expect(['one', 'two'].map((id) => embedOf(layerOf(board, id))!.path)).toEqual(['docs/b.md', 'docs/b.md']);
  expect(layerOf(board, 'two').imageSrc).toBe(layerOf(board, 'one').imageSrc);
});

test('the drawing shows headings, lists, tables and pictures that were read; markup of the text stays text', () => {
  const text = '# Title\n\nSome **bold** <script>alert(1)</script> & more\n\n- [x] done\n- open\n\n1. first\n\n| a | b |\n|---|---|\n| c | d |\n\n> said\n\n```\n  code\n```\n\n![sea](sea.png)\n\n![far](https://example.test/far.png)\n';
  expect(picturesOf(text)).toEqual(['sea.png', 'https://example.test/far.png']);
  const svg = markdownStill(text, 440, 1200, new Map([['sea.png', { href: 'data:image/png;base64,AAAA', w: 100, h: 50 }]]));
  for (const word of ['Title', 'bold', 'done', 'first', 'said', 'code', '[far]', 'data:image/png;base64,AAAA']) expect(svg).toContain(word);
  expect(svg).not.toContain('<script');
  expect(svg).not.toContain('https://example.test');
});

test('a picture beside the document is part of the drawing; one outside the project is not read', async () => {
  const d = desk(), red = await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
  d.doc('docs/pictures/red.png', red); d.doc('docs/plan.md', '![red](pictures/red.png)\n');
  const one = layerOf((await d.ops({ op: 'add-embed', frame: 'f', id: 'one', at: { w: 300, h: 300 }, embed: { kind: 'markdown', doc: 'docs/plan.md' } })).body.board, 'one');
  const { data, info } = await sharp(Buffer.from(one.imageSrc!.split(',')[1]!, 'base64')).removeAlpha().raw().toBuffer({ resolveWithObject: true }), at = (100 * info.width + 100) * info.channels;
  expect([data[at], data[at + 1], data[at + 2]]).toEqual([255, 0, 0]);
});

/** The smallest file that is a PDF with two empty pages. */
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\n4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] >>\nendobj\ntrailer << /Size 5 /Root 1 0 R >>\n%%EOF\n');

test('a PDF from outside is kept byte for byte; the same file again is the same document; what is no PDF is refused', async () => {
  const d = desk(), place = { resolveRepository: () => ({ repoRoot: d.root, repoSource: 'project' as const }) };
  const bring = async (name: string, bytes: Uint8Array) => (await handleDesignDocs(new Request(`http://x/v1/design/docs?action=bring-pdf&name=${encodeURIComponent(name)}`, { method: 'POST', body: Buffer.from(bytes) as unknown as BodyInit }), place)).json() as Promise<{ ok: boolean; path?: string }>;
  expect(await bring('../봄 안내.pdf', PDF)).toEqual({ ok: true, path: 'docs/embeds/봄 안내.pdf' });
  expect(Buffer.compare(readFileSync(join(d.root, 'docs/embeds/봄 안내.pdf')), PDF)).toBe(0);
  expect((await bring('봄 안내', PDF)).path).toBe('docs/embeds/봄 안내.pdf');
  expect((await bring('봄 안내', new TextEncoder().encode('%PDF-1.4 other'))).path).toBe('docs/embeds/봄 안내-2.pdf');
  expect((await bring('page', new TextEncoder().encode('<html>'))).ok).toBe(false);
  expect(readdirSync(join(d.root, 'docs/embeds')).sort()).toEqual(['봄 안내-2.pdf', '봄 안내.pdf']);
  const made = await d.ops({ op: 'add-embed', frame: 'f', id: 'one', embed: { kind: 'pdf', doc: 'docs/embeds/봄 안내.pdf' } });
  expect([made.status, embedOf(layerOf(made.body.board, 'one'))?.path, layerOf(made.body.board, 'one').imageSrc !== NO_STILL]).toEqual([200, 'docs/embeds/봄 안내.pdf', true]);
});

test('a PDF goes along into another project, with the page that is meant', async () => {
  const from = desk(); from.doc('docs/a.pdf', PDF);
  const to = desk({ projectFolder: (id) => (id === 'first' ? from.root : null) });
  const made = await to.ops({ op: 'add-layer', frame: 'f', layer: { id: 'one', embed: { kind: 'pdf', doc: 'docs/a.pdf#page=2', from: 'first' } } });
  expect([made.status, embedOf(layerOf(made.body.board, 'one'))?.path, Buffer.compare(readFileSync(join(to.root, 'docs/embeds/a.pdf')), PDF)]).toEqual([200, 'docs/embeds/a.pdf#page=2', 0]);
  const third = desk();
  await takeEmbedsAlong(to.root, third.root, made.body.board);
  expect(Buffer.compare(readFileSync(join(third.root, 'docs/embeds/a.pdf')), PDF)).toBe(0);
});

test('the cover of a PDF has its name and its page, and markup in a name stays text', () => {
  const svg = pdfStill('봄 <b> 안내', 2, 6, 440, 560);
  for (const word of ['봄 &lt;b&gt; 안내', '2 / 6', 'PDF']) expect(svg).toContain(word);
  expect(pdfStill('가'.repeat(400), 1, null, 200, 300)).toContain('…');
});

test('a reference without a page is written as older versions write it', () => {
  const said = (data: string) => JSON.parse(/elEm(\[.*?\])/u.exec(Buffer.from(data.split(',')[1]!, 'base64').toString('utf8'))![1]!) as unknown[];
  const ref = { kind: 'pdf', path: 'docs/a.pdf', seen: '', w: 1, h: 2 } as const;
  expect(said(embedData(ref))).toEqual(['pdf', 'docs/a.pdf', '', 1, 2]);
  expect(said(embedData({ ...ref, page: 3 }))).toEqual(['pdf', 'docs/a.pdf', '', 1, 2, 3]);
});
