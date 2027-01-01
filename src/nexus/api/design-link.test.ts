// DESIGN-WEB-LINK — the link through the real boards' door: what it opens, and what it never opens.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard } from '../../design/design-model';
import { createDesignStore } from '../../design/design-store';
import { handleDesignBoards } from './design-boards';
import { cameOverPrivateNetwork, designLinkDoor, endDesignLink, listDesignLinks, makeDesignLink } from './design-link';

let folder: string, dir: string;
const AT = '2026-12-28T00:00:00.000Z', HOST = 'https://hq.net.ts.net:31415';
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'design-link-')); dir = join(folder, 'state');
  for (const id of ['icon', 'other']) createDesignStore({ projectRoot: folder }).saveBoard(createDesignBoard({ id, projectId: 'p', title: id, updatedAt: AT }));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const ask = (path: string, init: RequestInit & { trusted?: boolean } = {}) => designLinkDoor(new Request(`${HOST}${path}`, init), { trusted: init.trusted ?? true, dir,
  boards: (req, pathname, root) => handleDesignBoards(req, pathname, { resolveRepository: () => ({ repoRoot: root, repoSource: 'project' }) }) });
const enter = async (key: string): Promise<{ cookie: string; to: string }> => { const answer = (await ask(`/design-link/${key}`))!; return { cookie: answer.headers.get('set-cookie')!.split(';')[0]!, to: answer.headers.get('location')! }; };
const draw = (cookie: string, id: string, body: unknown, more: Record<string, string> = {}) => ask(`/v1/design/boards/${id}`, { method: 'POST', headers: { cookie, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...more }, body: JSON.stringify(body) });

test('one press opens the board; it can be read and drawn on', async () => {
  const link = makeDesignLink({ folder, boards: ['icon'] }, dir), answer = (await ask(`/design-link/${link.key}`))!;
  expect(answer.status).toBe(303);
  expect(answer.headers.get('set-cookie')).toMatch(/Path=\/v1\/design\/boards; Max-Age=\d+; HttpOnly; SameSite=Strict; Secure$/);
  const { cookie, to } = await enter(link.key);
  expect(to).toBe('/app/design/link/?board=icon');
  expect((await (await ask('/v1/design/boards/icon', { headers: { cookie } }))!.json()).board.title).toBe('icon');
  expect((await draw(cookie, 'icon', { action: 'canvas-ops', ops: [{ op: 'add-frame', id: 'a', title: '첫 시안' }] }))!.status).toBe(200);
  expect(createDesignStore({ projectRoot: folder }).loadBoard('icon')!.frames.map((f) => f.title)).toEqual(['첫 시안']);
  expect((await (await ask('/v1/design/boards', { headers: { cookie } }))!.json()).boards.map((b: { id: string }) => b.id)).toEqual(['icon']);
});

test('it opens nothing else: other boards, other work, other sites, other roads', async () => {
  const { cookie } = await enter(makeDesignLink({ folder, boards: ['icon'] }, dir).key);
  expect((await ask('/v1/design/boards/other', { headers: { cookie } }))!.status).toBe(403);
  for (const action of ['apply', 'copy-project', 'verify-screen', 'playtest', 'propose-edit', undefined]) expect((await draw(cookie, 'icon', { action }))!.status).toBe(403);
  expect((await ask('/v1/design/boards/icon/apply-to-code', { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{"action":"apply"}' }))!.status).toBe(403);
  expect((await ask('/v1/design/boards/icon?project=elsewhere', { headers: { cookie } }))!.status).toBe(403);
  expect((await draw(cookie, 'icon', { action: 'undo' }, { 'sec-fetch-site': 'cross-site' }))!.status).toBe(403);
  expect((await ask('/v1/design/boards/icon', { method: 'PUT', headers: { cookie } }))!.status).toBe(403);
  // every other address, and a request that did not come over the private network, goes on to the ordinary doors
  for (const path of ['/v1/chat', '/v1/design/direction', '/v1/design/boardsx', '/app/chat/']) expect(await ask(path, { headers: { cookie } })).toBeUndefined();
  expect(await ask('/v1/design/boards/icon', { headers: { cookie }, trusted: false })).toBeUndefined();
  expect((await ask(`/design-link/${cookie.split('=')[1]}`, { trusted: false }))!.status).toBe(404);
});

test('look only, ended and run-out links; only the hash is kept, in a private file', async () => {
  const look = makeDesignLink({ folder, look: true }, dir), { cookie, to } = await enter(look.key);
  expect(to).toBe('/app/design/link/');
  expect((await ask('/v1/design/boards/other?space=mine', { headers: { cookie } }))!.status).toBe(200);
  writeFileSync(join(folder, '.elanous/design/boards/._icon.json'), 'notes of a Mac');
  expect((await (await ask('/v1/design/boards', { headers: { cookie } }))!.json()).boards).toHaveLength(2);
  expect(await (await ask('/v1/design/boards', { headers: { cookie } }))!.text()).not.toContain(folder);
  expect((await draw(cookie, 'icon', { action: 'undo' }))!.status).toBe(403);
  const file = join(dir, 'design-links.json');
  expect(readFileSync(file, 'utf8')).not.toContain(look.key);
  expect(statSync(file).mode & 0o077).toBe(0);
  expect(endDesignLink(look.id, dir)).toBe(true);
  expect(await ask('/v1/design/boards/other', { headers: { cookie } })).toBeUndefined();
  expect((await ask(`/design-link/${look.key}`))!.status).toBe(410);
  makeDesignLink({ folder, days: 1 }, dir, Date.now() - 2 * 86_400_000);
  expect(listDesignLinks(dir)).toEqual([]);
  expect(() => makeDesignLink({ folder, days: 31 }, dir)).toThrow();
});

test('the private network: a device named by Tailscale, not the open internet or another host', () => {
  const from = (url: string, headers: Record<string, string> = {}, peer = '127.0.0.1') => cameOverPrivateNetwork(new Request(url, { headers }), peer);
  expect(from(`${HOST}/x`, { 'tailscale-user-login': 'a@b' })).toBe(true);
  expect(from(`${HOST}/x`)).toBe(false);
  expect(from('https://someone.example/x', { 'tailscale-user-login': 'a@b' })).toBe(false);
  expect(from(`${HOST}/x`, { 'tailscale-user-login': 'a@b' }, '100.1.2.3')).toBe(false);
});
