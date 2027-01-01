import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesignLinks, type DesignLinkDesk } from './design-link-desk';
import { designLinkDoor, listDesignLinks, makeDesignLink } from './design-link';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const desk = (more: Partial<DesignLinkDesk> = {}): DesignLinkDesk & { dir: string } => {
  const dir = mkdtempSync(join(tmpdir(), 'design-links-')); dirs.push(dir);
  return { place: async () => ({ folder: '/work', boards: ['one', 'two'] }), base: async () => 'https://mac.net.ts.net', dir, ...more };
};
const post = (body: unknown) => new Request('http://x/v1/design/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('the owner makes a link that only looks at one board, sees it in the list and ends it', async () => {
  const d = desk(), made = await (await handleDesignLinks(post({ action: 'make', board: 'one', days: 7, look: false }), d)).json() as { id: string; url: string; qr: string };
  expect(made.url).toStartWith('https://mac.net.ts.net/design-link/edl_');
  expect(made.qr).toStartWith('data:image/png;base64,');
  expect(listDesignLinks(d.dir)).toMatchObject([{ id: made.id, folder: '/work', boards: ['one'], look: true }]);
  const cookie = `elanous_design_link=${made.url.split('/').at(-1)}`, boards = async () => Response.json({ ok: true, boards: [] });
  const write = await designLinkDoor(new Request('http://x/v1/design/boards/one', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"action":"canvas-ops"}' }), { trusted: true, dir: d.dir, boards });
  expect(write!.status).toBe(403);
  const seen = async (board: string) => ((await (await handleDesignLinks(new Request(`http://x/v1/design/links?board=${board}`), d)).json()) as { links: { id: string }[] }).links.map((l) => l.id);
  expect(await seen('one')).toEqual([made.id]);
  expect(await seen('two')).toEqual([]);
  expect(await (await handleDesignLinks(post({ action: 'end', id: made.id }), d)).json()).toEqual({ ok: true });
  expect(listDesignLinks(d.dir)).toEqual([]);
});

test('an unknown board, a wrong length, no private network and links of another folder are refused', async () => {
  const d = desk(), status = async (body: unknown, on = d) => (await handleDesignLinks(post(body), on)).status;
  expect(await status({ action: 'make', board: 'three', days: 7 })).toBe(404);
  for (const days of [0, 31, 1.5, '7']) expect(await status({ action: 'make', board: 'one', days })).toBe(400);
  expect(await status({ action: 'make', board: 'one', days: 7 }, { ...d, base: async () => null })).toBe(503);
  const other = makeDesignLink({ folder: '/elsewhere' }, d.dir);
  expect(await (await handleDesignLinks(post({ action: 'end', id: other.id }), d)).json()).toEqual({ ok: false });
  expect(listDesignLinks(d.dir)).toHaveLength(1);
});

test('document selections reject invalid paths and remain separate from board links', async () => {
  const root = mkdtempSync(join(tmpdir(), 'design-doc-selection-')); dirs.push(root);
  mkdirSync(join(root, 'docs')); writeFileSync(join(root, 'docs', 'one.md'), 'one'); writeFileSync(join(root, 'docs', 'two.md'), 'two');
  const d = desk({ place: async () => ({ folder: root, boards: ['one'] }) });
  for (const docPaths of [[], ['docs/one.md', 'docs/one.md'], ['docs/../one.md'], ['docs/missing.md'], ['README.md']]) {
    expect((await handleDesignLinks(post({ action: 'make', docPaths, days: 1 }), d)).status).toBe(400);
  }
  const made = await (await handleDesignLinks(post({ action: 'make', docPaths: ['docs/one.md', 'docs/two.md'], days: 1 }), d)).json() as { id: string };
  const all = await (await handleDesignLinks(new Request('http://x/v1/design/links'), d)).json() as { links: { id: string; docPaths: string[] }[] };
  expect(all.links).toMatchObject([{ id: made.id, docPaths: ['docs/one.md', 'docs/two.md'] }]);
  const board = await (await handleDesignLinks(new Request('http://x/v1/design/links?board=one'), d)).json() as { links: unknown[] };
  expect(board.links).toEqual([]);
  expect(await (await handleDesignLinks(post({ action: 'end', id: made.id }), d)).json()).toEqual({ ok: true });
  expect(await (await handleDesignLinks(post({ action: 'end', id: made.id }), d)).json()).toEqual({ ok: false });
});
