import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDesktopActiveProject } from './desktop-active-project.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'active-project-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const deps = (over = {}) => ({ authorize: () => true, stateRoot: root, exists: (id: string) => id === 'proj-b', now: () => new Date('2026-12-05T07:00:00.000Z'), ...over });
const post = (projectId: unknown) => new Request('http://x/v1/desktop/active-project', { method: 'POST', body: JSON.stringify({ projectId }) });

test('the opened folder\'s project is remembered and read back; nothing before', async () => {
  expect(await (await handleDesktopActiveProject(new Request('http://x/v1/desktop/active-project'), deps())).json()).toEqual({ projectId: null, at: null });
  expect((await handleDesktopActiveProject(post('proj-b'), deps())).status).toBe(200);
  expect(await (await handleDesktopActiveProject(new Request('http://x/v1/desktop/active-project'), deps())).json()).toEqual({ projectId: 'proj-b', at: '2026-12-05T07:00:00.000Z' });
});

test('an unknown project is refused, unauthorized is 401, and a project removed later reads as none', async () => {
  expect((await handleDesktopActiveProject(post('proj-x'), deps())).status).toBe(404);
  expect((await handleDesktopActiveProject(post(7), deps())).status).toBe(404);
  expect((await handleDesktopActiveProject(post('proj-b'), deps({ authorize: () => false }))).status).toBe(401);
  await handleDesktopActiveProject(post('proj-b'), deps());
  expect(await (await handleDesktopActiveProject(new Request('http://x/v1/desktop/active-project'), deps({ exists: () => false }))).json()).toEqual({ projectId: null, at: null });
});
