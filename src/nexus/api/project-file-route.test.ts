// DESKTOP-DIRECTOR-CHAT — a project's picture/page reaches the chat from the daemon; nothing else leaves the folder.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Project } from '../../project/project-store.js';
import { handleProjectFileRaw, PROJECT_FILE_RAW_PATH } from './project-file-route.js';

const root = mkdtempSync(join(tmpdir(), 'project-file-route-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const folder = join(root, 'seat');
const outside = join(root, 'elsewhere');
mkdirSync(join(folder, 'shots'), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(folder, 'shots', 'board.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
writeFileSync(join(folder, 'mock.html'), '<h1>mock</h1>');
writeFileSync(join(folder, '.env'), 'SECRET=1');
writeFileSync(join(outside, 'other.png'), 'x');
symlinkSync(join(outside, 'other.png'), join(folder, 'escape.png'));
const projects = (): Project[] => [{ id: 'p1', name: 'seat', createdAt: '2026-12-09T00:00:00.000Z', primaryFolder: folder } as Project];
const get = (path: string, method = 'GET') =>
  handleProjectFileRaw(new Request(`http://127.0.0.1${PROJECT_FILE_RAW_PATH}?path=${encodeURIComponent(path)}`, { method }), { projects });

test('a picture inside the project folder is served with its media type', async () => {
  const res = await get(join(folder, 'shots', 'board.png'));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/png');
  expect(res.headers.get('content-security-policy')).toBe(null);
  expect((await res.arrayBuffer()).byteLength).toBe(4);
});

test('an HTML page is served in a sandbox (opaque origin)', async () => {
  const res = await get(join(folder, 'mock.html'));
  expect(res.status).toBe(200);
  expect(res.headers.get('content-security-policy')).toBe('sandbox allow-scripts');
});

test('outside a project · a link out of it · a secret kind · a relative path · a write are refused', async () => {
  expect((await get(join(outside, 'other.png'))).status).toBe(403);
  expect((await get(join(folder, 'escape.png'))).status).toBe(403);
  expect((await get(join(folder, '.env'))).status).toBe(415);
  expect((await get('shots/board.png')).status).toBe(400);
  expect((await get(join(folder, 'missing.png'))).status).toBe(404);
  expect((await get(join(folder, 'shots', 'board.png'), 'POST')).status).toBe(405);
});

test('scene: parent-directory symlink swap — the folder is swapped for a link out of the project between the check and the open; the descriptor path (/dev/fd) names the outside file → refused, no secret leaves', async () => {
  const swapDir = join(folder, 'swap');
  mkdirSync(swapDir, { recursive: true });
  writeFileSync(join(swapDir, 'pic.png'), 'inside');
  writeFileSync(join(outside, 'pic.png'), 'SECRET');
  let swapped = false;
  // Swap right after the route's first resolution: the folder becomes a link to the outside folder.
  const projectsThenSwap = (): Project[] => {
    if (!swapped) { swapped = true; renameSync(swapDir, swapDir + '.orig'); symlinkSync(outside, swapDir); }
    return projects();
  };
  const res = await handleProjectFileRaw(new Request(`http://127.0.0.1${PROJECT_FILE_RAW_PATH}?path=${encodeURIComponent(join(swapDir, 'pic.png'))}`), { projects: projectsThenSwap });
  expect(res.status).not.toBe(200);
  expect(res.status === 409 || res.status === 404 || res.status === 403).toBe(true);
});

test('a FIFO named like a picture never blocks the read (non-blocking open · not a file)', async () => {
  const fifo = join(folder, 'pipe.png');
  if (spawnSync('mkfifo', [fifo]).status !== 0) return;
  const res = await Promise.race([get(fifo), new Promise<Response>((r) => setTimeout(() => r(new Response(null, { status: 599 })), 3000))]);
  expect(res.status).toBe(404);
});
