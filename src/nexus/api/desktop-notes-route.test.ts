import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesktopNotes } from './desktop-notes-route';

// A plain folder — no git, no .obsidian — is a vault.
const base = mkdtempSync(join(tmpdir(), 'desktop-notes-'));
const vault = join(base, 'vault');
mkdirSync(join(vault, 'Projects'), { recursive: true });
mkdirSync(join(vault, '.obsidian'));
writeFileSync(join(vault, 'Inbox.md'), '# Inbox\n\nBuy oat milk\n');
writeFileSync(join(vault, 'Projects', 'Launch plan.md'), '# Launch\n\nShip the desktop utilities menu\n');
writeFileSync(join(vault, '.obsidian', 'workspace.md'), 'tool state');
writeFileSync(join(vault, 'image.png'), 'x');
writeFileSync(join(base, 'outside.md'), 'secret');
symlinkSync(base, join(vault, 'escape'));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const call = (path: string, init?: RequestInit, authorized = true) =>
  handleDesktopNotes(new Request(`http://device${path}`, init), { authorize: () => authorized });
const qs = (extra: Record<string, string> = {}) => new URLSearchParams({ folder: vault, ...extra }).toString();

test('lists only Markdown notes of the folder, hidden tool folders left out', async () => {
  const res = await call(`/v1/desktop/notes?${qs()}`);
  expect(res.status).toBe(200);
  const body = await res.json() as { notes: { path: string }[]; total: number };
  expect(body.notes.map((n) => n.path).sort()).toEqual(['Inbox.md', 'Projects/Launch plan.md']);
  expect(body.total).toBe(2);
});

test('search matches names and text, with a snippet', async () => {
  const body = await (await call(`/v1/desktop/notes?${qs({ q: 'desktop utilities' })}`)).json() as { matches: { path: string; snippet: string; line: number }[] };
  expect(body.matches).toEqual([expect.objectContaining({ path: 'Projects/Launch plan.md', snippet: 'Ship the desktop utilities menu', line: 3 })]);
  const byName = await (await call(`/v1/desktop/notes?${qs({ q: 'inbox' })}`)).json() as { matches: { path: string }[] };
  expect(byName.matches.map((m) => m.path)).toEqual(['Inbox.md']);
});

test('read, create (no overwrite) and edit (refused when changed underneath)', async () => {
  const read = await (await call(`/v1/desktop/notes/read?${qs({ path: 'Inbox.md' })}`)).json() as { text: string; mtimeMs: number };
  expect(read.text).toContain('Buy oat milk');
  const put = (body: Record<string, unknown>) => call('/v1/desktop/notes/file', { method: 'PUT', body: JSON.stringify({ folder: vault, ...body }) });
  expect((await put({ path: 'Daily/2026-12-04.md', text: '# Today\n', create: true })).status).toBe(200);
  expect(readFileSync(join(vault, 'Daily', '2026-12-04.md'), 'utf8')).toBe('# Today\n');
  expect((await put({ path: 'Daily/2026-12-04.md', text: 'again', create: true })).status).toBe(409);
  expect((await put({ path: 'Inbox.md', text: 'edited', baseMtimeMs: read.mtimeMs - 1000 })).status).toBe(409);
  expect((await put({ path: 'Inbox.md', text: 'edited', baseMtimeMs: read.mtimeMs })).status).toBe(200);
  expect(readFileSync(join(vault, 'Inbox.md'), 'utf8')).toBe('edited');
});

test('paths never leave the folder; only .md; owner only; a missing folder is named', async () => {
  const put = (path: string) => call('/v1/desktop/notes/file', { method: 'PUT', body: JSON.stringify({ folder: vault, path, text: 'x', create: true }) });
  expect((await put('../outside2.md')).status).toBe(400);
  expect((await put('/etc/x.md')).status).toBe(400);
  expect((await put('notes.txt')).status).toBe(400);
  expect((await put('escape/via-link.md')).status).toBe(400);
  expect((await put('escape/newdir/x.md')).status).toBe(400);
  expect((await call(`/v1/desktop/notes/read?${qs({ path: 'escape/outside.md' })}`)).status).toBe(400);
  expect((await call(`/v1/desktop/notes?${qs()}`, undefined, false)).status).toBe(401);
  const gone = await call(`/v1/desktop/notes?folder=${encodeURIComponent(join(base, 'nope'))}`);
  expect(gone.status).toBe(404);
  expect(await gone.json()).toEqual({ error: 'folder-not-found' });
  expect((await call('/v1/desktop/notes?folder=relative/path')).status).toBe(400);
});

// DESKTOP-NOTE-MARKDOWN-PREVIEW — the rendered note view follows links the way Obsidian does, read-only, inside the folder.
test('resolve: a [[link]] finds the note beside, at the top, then by name anywhere — never outside', async () => {
  mkdirSync(join(vault, 'Deep', 'Er'), { recursive: true });
  writeFileSync(join(vault, 'Deep', 'Er', 'Buried idea.md'), '# Buried\n');
  writeFileSync(join(vault, 'Projects', 'Budget.markdown'), '# Budget\n');
  const resolveOf = async (from: string, target: string) => {
    const res = await call(`/v1/desktop/notes/resolve?${qs({ from, target })}`);
    return res.status === 200 ? ((await res.json()) as { path: string }).path : res.status;
  };
  expect(await resolveOf('Projects/Launch plan.md', 'Budget')).toBe('Projects/Budget.markdown');
  expect(await resolveOf('Projects/Launch plan.md', 'Inbox')).toBe('Inbox.md');
  expect(await resolveOf('Projects/Launch plan.md', 'Inbox#Groceries')).toBe('Inbox.md');
  expect(await resolveOf('Inbox.md', 'buried idea')).toBe('Deep/Er/Buried idea.md');
  expect(await resolveOf('Inbox.md', 'Launch plan|the plan')).toBe('Projects/Launch plan.md');
  expect(await resolveOf('Inbox.md', '../outside')).toBe(404);
  expect(await resolveOf('Inbox.md', 'escape/outside')).toBe(404);
  expect(await resolveOf('Inbox.md', '/etc/passwd')).toBe(404);
  expect(await resolveOf('Inbox.md', 'Nowhere')).toBe(404);
  expect((await call(`/v1/desktop/notes/resolve?${qs({ from: 'Inbox.md', target: 'Inbox' })}`, undefined, false)).status).toBe(401);
});

test('asset: a note picture is served read-only (extension and size from the registry), never a page', async () => {
  mkdirSync(join(vault, 'attachments'), { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  writeFileSync(join(vault, 'attachments', 'diagram one.png'), png);
  writeFileSync(join(vault, 'Projects', 'shot.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  writeFileSync(join(vault, 'secret.txt'), 'not a picture');
  const asset = (from: string, ref: string) => call(`/v1/desktop/notes/asset?${qs({ from, ref })}`);
  const byName = await asset('Projects/Launch plan.md', 'diagram one.png');
  expect(byName.status).toBe(200);
  expect(byName.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await byName.arrayBuffer()).equals(png)).toBe(true);
  expect((await asset('Inbox.md', 'attachments/diagram%20one.png')).status).toBe(200);
  const svg = await asset('Projects/Launch plan.md', 'shot.svg');
  expect(svg.status).toBe(200);
  expect(svg.headers.get('content-security-policy')).toContain('sandbox');
  expect(svg.headers.get('x-content-type-options')).toBe('nosniff');
  expect((await asset('Inbox.md', 'secret.txt')).status).toBe(404);
  expect((await asset('Inbox.md', '../outside.md')).status).toBe(404);
  expect((await asset('Inbox.md', 'https://example.com/a.png')).status).toBe(404);
  const tiny = await handleDesktopNotes(new Request(`http://device/v1/desktop/notes/asset?${qs({ from: 'Inbox.md', ref: 'diagram one.png' })}`), {
    authorize: () => true,
    limits: () => ({ listMax: 5000, resultsMax: 300, searchFileBytesMax: 1000000, searchTotalBytesMax: 20000000, noteBytesMax: 5000000, assetBytesMax: 4, assetExtensions: ['png'] }),
  });
  expect(tiny.status).toBe(413);
});
