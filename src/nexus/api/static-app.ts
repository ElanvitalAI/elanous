// NEXUS · /app/* static handler (Track 5.A · 2026-05-07)
//
// Migrates daemon-public-server.ts:892-916 의 static handler 를 NEXUS HTTP
// 로 옮긴다. v6 hard landing decision #18 의 자연스러운 마무리 — daemon-
// public-server 는 freeze, NEXUS 가 단일 process · 단일 port (31415).
//
// Resolution order (daemon-public 와 동일):
//   1. exact file (`/app/foo.css` → `<root>/foo.css`)
//   2. directory index (`/app/chat/` → `<root>/chat/index.html`) —
//      Next.js export trailingSlash 페이지 호환
//   3. exported 404 page (`/app/anything-unknown` → `<root>/404.html`)
//
// Path traversal: resolve() + prefix 비교로 차단.
// 무엇을 브라우저가 간직하는지 · 압축 · 옛 창의 파일 = static-keep.ts (APP-FILES-KEPT-BY-BROWSER).

import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, join as joinPath, normalize, resolve, sep } from 'node:path';
import { earlierBuildFile, fileTag, keepRule, NEVER_KEEP } from './static-keep.js';

export const STATIC_PATH_PREFIX = '/app';

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
};

function notFound(body = JSON.stringify({ error: 'not-found' })): Response {
  return new Response(body, {
    status: 404,
    headers: { 'content-type': 'application/json', 'cache-control': NEVER_KEEP },
  });
}

function fileAnswer(pathname: string, file: string, method = 'GET'): Response {
  const body = readFileSync(file);
  const type = MIME_BY_EXT[extname(file).toLowerCase()] ?? 'application/octet-stream';
  const keep = keepRule(pathname, type);
  const headers = { 'content-type': type, 'cache-control': keep, ...(keep === NEVER_KEEP ? {} : { etag: fileTag(file, body) }) };
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
}

export interface StaticAppOpts {
  /** Absolute path to the directory served at /app/*. */
  staticDir: string;
}

export function pathMatchesStaticPrefix(pathname: string): boolean {
  return pathname === STATIC_PATH_PREFIX || pathname.startsWith(`${STATIC_PATH_PREFIX}/`);
}

/** Read a bare-origin asset only inside the real build tree, with no 404-page fallback. */
export function handleBareStaticAsset(url: URL, opts: StaticAppOpts, method: string): Response {
  try {
    const root = realpathSync(opts.staticDir);
    const asked = joinPath(root, url.pathname.slice('/app/'.length));
    const earlier = existsSync(asked) ? undefined : earlierBuildFile(url.pathname, opts.staticDir);
    if (earlier) return fileAnswer(url.pathname, earlier, method);
    const file = realpathSync(asked);
    if (!file.startsWith(root + sep) || !statSync(file).isFile()) return notFound();
    return fileAnswer(url.pathname, file, method);
  } catch { return notFound(); }
}

export function handleStaticAppRequest(
  url: URL,
  opts: StaticAppOpts,
): Response {
  if (!pathMatchesStaticPrefix(url.pathname)) return notFound();
  const root = resolve(opts.staticDir);
  let rel = url.pathname.slice(STATIC_PATH_PREFIX.length);
  if (rel === '' || rel === '/') rel = '/index.html';
  const resolved = resolve(joinPath(opts.staticDir, normalize(rel)));
  if (resolved !== root && !resolved.startsWith(root + sep)) return notFound();

  let filePath = resolved;
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    const dirIndex = joinPath(filePath, 'index.html');
    if (existsSync(dirIndex)) filePath = dirIndex;
  }
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    const earlier = earlierBuildFile(url.pathname, opts.staticDir);
    if (earlier) return fileAnswer(url.pathname, earlier);
    const notFoundPath = joinPath(root, '404.html');
    if (!existsSync(notFoundPath) || !statSync(notFoundPath).isFile()) return notFound();
    return new Response(readFileSync(notFoundPath), {
      status: 404, headers: { 'content-type': MIME_BY_EXT['.html']!, 'cache-control': NEVER_KEEP },
    });
  }
  return fileAnswer(url.pathname, filePath);
}
