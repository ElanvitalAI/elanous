import { readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInstantAppStore, isInstantSlug } from '../instant-apps/store.js';
import { instantAppsPolicy } from '../instant-apps/abilities.js';
import { capturePreviewPictures, type PictureSize } from './picture.js';

const pending = new Map<string, Promise<void>>();
const dir = (root: string, slug: string) => join(root, 'instant-apps', slug);
const file = (root: string, slug: string, version: number, size: PictureSize) => join(dir(root, slug), `v${version}.${size}.png`);

/** Capture only the saved page, through a temporary loopback server with no application credentials. */
export async function capturePagePictures(root: string, slug: string, version: number, html: string): Promise<void> {
  if (readPagePicture(root, slug, version, 'wide') && readPagePicture(root, slug, version, 'phone')) return;
  const key = file(root, slug, version, 'wide');
  const existing = pending.get(key);
  if (existing) return existing;
  const task = capture(root, slug, version, html);
  pending.set(key, task);
  try { await task; } finally { pending.delete(key); }
}

async function capture(root: string, slug: string, version: number, html: string): Promise<void> {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    return new URL(request.url).pathname === '/' ? new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }) : new Response('Not found', { status: 404 });
  } });
  try {
    const pictures = await capturePreviewPictures(`http://127.0.0.1:${server.port}/`, { timeoutMs: 3000, maxBytes: 2_000_000 });
    const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
    if (!store.read(slug)?.versions.some(v => v.n === version) || store.page(slug, version) !== html) return;
    for (const size of ['wide', 'phone'] as const) {
      const path = file(root, slug, version, size);
      const temp = `${path}.${randomUUID()}.tmp`;
      try { writeFileSync(temp, pictures[size].bytes, { mode: 0o600 }); renameSync(temp, path); }
      finally { rmSync(temp, { force: true }); }
    }
    const retained = new Set(store.read(slug)?.versions.map(v => v.n) ?? []);
    for (const name of readdirSync(dir(root, slug))) {
      const match = /^v([1-9]\d*)\.(wide|phone)\.png$/.exec(name);
      if (match && !retained.has(Number(match[1]))) rmSync(join(dir(root, slug), name), { force: true });
    }
  } finally { server.stop(true); }
}

export function readPagePicture(root: string, slug: string, version: number, size: PictureSize): Buffer | null {
  if (!isInstantSlug(slug) || !Number.isSafeInteger(version) || version < 1) return null;
  const store = createInstantAppStore(join(root, 'instant-apps'), instantAppsPolicy());
  if (!store.read(slug)?.versions.some(v => v.n === version) || !store.page(slug, version)) return null;
  try { return readFileSync(file(root, slug, version, size)); } catch { return null; }
}
