import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNexusState } from '../state/state.js';
import { TabRegistry } from '../state/tab-registry.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { handleDesignDocs } from './design-docs';
import { NexusEventBus } from './event-bus.js';
import { routeRequest } from './http-server.js';
import { DESIGN_DOCS_PATH } from './rest-route-paths.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const project = () => { const d = mkdtempSync(join(tmpdir(), 'design-docs-route-')); dirs.push(d); writeFileSync(join(d, 'a.md'), 'one'); return d; };
const at = (more = '') => `http://127.0.0.1${DESIGN_DOCS_PATH}${more}`;

test('only the owner of this computer reaches the documents', async () => {
  const d = project(), state = createNexusState({ nexusVersion: 'test', phase: 'test' }), eventBus = new NexusEventBus();
  state.bus = eventBus;
  const ask = (init: RequestInit = {}) => routeRequest(new Request(at('?path=a.md'), init), { state, eventBus, registry: new TabRegistry(state),
    metaApi: { bearerToken: 'owner-key-of-the-test', noAuth: false }, 
    designBoards: { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' }) } } as never, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef()) as Promise<Response>;
  const stranger = { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' };
  expect((await ask({ headers: stranger })).status).toBe(401);
  expect((await ask({ method: 'PUT', headers: stranger, body: '{"text":"two","version":"x"}' })).status).toBe(401);
  expect((await ask({ headers: { ...stranger, authorization: 'Bearer another-key' } })).status).toBe(401);
  expect(await (await ask({ headers: { authorization: 'Bearer owner-key-of-the-test' } })).json()).toMatchObject({ ok: true, kind: 'markdown', text: 'one' });
  expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('one');
});

test('the project of the address decides the folder, and no project is an empty list', async () => {
  const d = project(), where = { resolveRepository: () => ({ repoRoot: null, repoSource: null }), projectFolder: (id: string) => (id === 'shop' ? d : null) };
  const listed = async (more: string) => (await (await handleDesignDocs(new Request(at(more)), where)).json()) as { folder: string | null; files: { path: string }[] };
  expect((await listed('?project=shop')).files.map((f) => f.path)).toEqual(['a.md']);
  expect(await listed('?project=other')).toMatchObject({ ok: true, folder: null, files: [] });
  expect(await listed('')).toMatchObject({ ok: true, folder: null, files: [] });
  expect((await handleDesignDocs(new Request(at('?path=a.md')), where)).status).toBe(404);
});

test('a save without its version, a wrong method and the bytes of a text are refused', async () => {
  const d = project(), where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const status = async (more: string, init?: RequestInit) => (await handleDesignDocs(new Request(at(more), init), where)).status;
  expect(await status('?path=a.md', { method: 'PUT', body: '{"text":"two"}' })).toBe(400);
  expect(await status('?path=a.md', { method: 'PUT', body: 'no json' })).toBe(400);
  expect(await status('?path=a.md', { method: 'DELETE' })).toBe(405);
  expect(await status('', { method: 'PUT', body: '{}' })).toBe(405);
  expect(await status('?path=a.md&raw=1')).toBe(404);
  writeFileSync(join(d, 'p.pdf'), '%PDF-');
  const pdf = await handleDesignDocs(new Request(at('?path=p.pdf&raw=1')), where);
  expect([pdf.headers.get('content-type'), pdf.headers.get('x-content-type-options'), await pdf.text()]).toEqual(['application/pdf', 'nosniff', '%PDF-']);
});

test('document search finds a path beyond the ordinary list cap', async () => {
  const d = project();
  // source: src/design/docs/doc-files.ts SHOWN_MOST
  for (let i = 0; i < 5001; i++) writeFileSync(join(d, `file-${String(i).padStart(5, '0')}.md`), 'x');
  writeFileSync(join(d, 'needle.md'), 'needle');
  const where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const ordinary = await (await handleDesignDocs(new Request(at()), where)).json() as { files: { path: string }[]; more?: boolean };
  expect(ordinary.more).toBe(true);
  expect(ordinary.files.some((file) => file.path === 'needle.md')).toBe(false);
  const found = await (await handleDesignDocs(new Request(at('?find=NEEDLE')), where)).json() as { files: { path: string }[]; more?: boolean };
  expect(found.files.map((file) => file.path)).toEqual(['needle.md']);
  expect(found.more).toBeUndefined();
});

test('search returns matching documents beyond the result cap across folders', async () => {
  const d = project();
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(d, 'first')); mkdirSync(join(d, 'later'));
  // source: src/design/docs/doc-files.ts SHOWN_MOST
  for (let i = 0; i < 5001; i++) writeFileSync(join(d, 'first', `match-${String(i).padStart(5, '0')}.md`), 'x');
  writeFileSync(join(d, 'later', 'match-final.md'), 'x');
  const where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const found = await (await handleDesignDocs(new Request(at('?find=match')), where)).json() as { files: { path: string }[]; more?: boolean };
  expect(found.files.length).toBe(5002);
  expect(found.files.at(-1)?.path).toBe('later/match-final.md');
  expect(found.more).toBeUndefined();
});

test('setting Markdown state preserves content and rejects stale or malformed metadata', async () => {
  const d = project(), where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const get = async () => (await (await handleDesignDocs(new Request(at('?path=a.md')), where)).json()) as { version: string };
  const set = (status: string, version: string) => handleDesignDocs(new Request(at('?path=a.md&action=state'), { method: 'POST', body: JSON.stringify({ status, version }) }), where);
  const initial = await get();
  expect((await set('approved', initial.version)).status).toBe(200);
  expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('---\nstatus: approved\n---\none');
  expect((await set('review', initial.version)).status).toBe(409);
  expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('---\nstatus: approved\n---\none');
  const current = await get();
  expect((await set('approved', current.version)).status).toBe(200);
  expect((await get()).version).toBe(current.version);
  writeFileSync(join(d, 'a.md'), '---\nstatus: broken\n---\none');
  expect((await set('approved', (await get()).version)).status).toBe(400);
  expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('---\nstatus: broken\n---\none');
});

test('editing an approved Markdown file moves it to review once', async () => {
  const d = project(), where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const get = async () => await (await handleDesignDocs(new Request(at('?path=a.md')), where)).json() as { text: string; version: string };
  const put = async (text: string, version: string) => await (await handleDesignDocs(new Request(at('?path=a.md'), { method: 'PUT', body: JSON.stringify({ text, version }) }), where)).json() as { ok: boolean; version: string; movedToReview?: boolean; reason?: string };
  const draft = await get();
  expect((await put('two', draft.version)).movedToReview).toBeUndefined();
  expect(readFileSync(join(d, 'a.md'), 'utf8')).toBe('two');
  const before = await get();
  await handleDesignDocs(new Request(at('?path=a.md&action=state'), { method: 'POST', body: JSON.stringify({ status: 'approved', version: before.version }) }), where);
  const approved = await get();
  expect((await put(approved.text, approved.version)).movedToReview).toBeUndefined();
  const [first, second] = await Promise.all([put(`${approved.text}!`, approved.version), put(`${approved.text}?`, approved.version)]);
  expect([first.ok, second.ok].sort()).toEqual([false, true]);
  const winner = first.ok ? first : second, loser = first.ok ? second : first;
  expect(winner.movedToReview).toBe(true);
  expect(loser.reason).toBe('changed');
  const review = await get();
  expect(review.text).toMatch(/^---\nstatus: review\n---\n/u);
  expect((await put(`${review.text}.`, review.version)).movedToReview).toBeUndefined();
});

test('selected developer export refuses missing, empty and duplicate paths', async () => {
  const d = project(), where = { resolveRepository: () => ({ repoRoot: d, repoSource: 'project' as const }) };
  const send = (paths: unknown) => handleDesignDocs(new Request(at('?action=export'), { method: 'POST', body: JSON.stringify({ audience: 'developer', paths }) }), where);
  expect((await send([])).status).toBe(400);
  expect((await send(['docs/missing.md'])).status).toBe(422);
  expect((await send(['docs/a.md', 'docs/a.md'])).status).toBe(400);
  expect((await send(['../a.md'])).status).toBe(422);
  expect((await send('docs/a.md')).status).toBe(400);
});
