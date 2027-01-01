// APP-FILES-KEPT-BY-BROWSER — what a browser may keep of the app's files, and how they travel.
// Until 12-26 every visit fetched every file again, unpacked: a chat page is about 4 MB, and a member away from home gets it through the relay.
//
// Three kinds, decided by name only:
//   - a build file with its content hash in the name: kept for a year. A new version has other names, so a kept one is never wrong.
//   - any other file (typefaces, icons, manifest, sw.js): kept, but the browser asks each time whether it changed (304 without the body).
//   - a page, a page's data (.txt), and every «not here»: never kept, so a new version is seen at the next opening.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const BUILD_PREFIX = '/app/_next/static/';
export const KEEP_LONG = 'public, max-age=31536000, immutable';
export const ASK_FIRST = 'no-cache';
export const NEVER_KEEP = 'no-store';

/** Next puts sixteen hex digits of the content into the name, eight for media. `_buildManifest.js` and `_ssgManifest.js` have none: they are asked about. */
export function isHashedBuildFile(pathname: string): boolean {
  if (!pathname.startsWith(BUILD_PREFIX)) return false;
  // A typeface or picture of the build: Next gives it eight digits of its content. It was asked about again at every start.
  if (/^\/app\/_next\/static\/media\/[^/]+\.[a-f0-9]{8}\.[a-z0-9]+$/.test(pathname)) return true;
  return /(?:^|[-.])[a-f0-9]{16}(?=[-.])/.test(pathname.slice(pathname.lastIndexOf('/') + 1));
}

export function keepRule(pathname: string, contentType: string): string {
  if (contentType.startsWith('text/html') || contentType.startsWith('text/plain')) return NEVER_KEEP;
  return isHashedBuildFile(pathname) ? KEEP_LONG : ASK_FIRST;
}

const tags = new Map<string, { mtimeMs: number; size: number; tag: string }>();

/** Weak, because the packed and the plain body of one file carry the same tag. */
export function fileTag(file: string, body: Uint8Array): string {
  const { mtimeMs, size } = statSync(file);
  const known = tags.get(file);
  if (known && known.mtimeMs === mtimeMs && known.size === size) return known.tag;
  if (tags.size >= 2_000) tags.clear(); // 출처: one build has about 200 files; ten builds fit
  const tag = `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
  tags.set(file, { mtimeMs, size, tag });
  return tag;
}

// Pictures, woff2 and wasm-in-gzip are packed already and stay as they are; a .ttf is not packed (2.47 MB → 1.38 MB, measured 12-26).
const PACKABLE = /^(?:text\/|application\/(?:javascript|json|manifest\+json|xml|wasm)|image\/svg\+xml|font\/ttf)/;
const packed = new Map<string, Uint8Array>();
let packedBytes = 0;
const PACKED_MOST = 32 * 1024 * 1024; // 출처: one build packed is about 8 MB with its typefaces

function acceptsGzip(header: string | null): boolean {
  return (header ?? '').split(',').some((part) => {
    const [name, ...rest] = part.trim().toLowerCase().split(';').map((s) => s.trim());
    return name === 'gzip' && !rest.some((r) => /^q=0(?:\.0*)?$/.test(r));
  });
}

/** Last step for a file or page of the app: «not changed» without a body, or the body packed when the browser can unpack it. */
export async function sendStatic(request: Request, response: Response): Promise<Response> {
  const headers = new Headers(response.headers);
  const tag = headers.get('etag');
  const packable = PACKABLE.test(headers.get('content-type') ?? '') && !headers.has('content-encoding');
  if (packable) headers.append('vary', 'Accept-Encoding');
  if (response.status === 200 && tag && (request.headers.get('if-none-match') ?? '').split(',').some((t) => t.trim() === tag)) {
    headers.delete('content-type');
    return new Response(null, { status: 304, headers });
  }
  if (!packable || request.method !== 'GET' || !response.body || !acceptsGzip(request.headers.get('accept-encoding')))
    return new Response(response.body, { status: response.status, headers });
  const plain = new Uint8Array(await response.arrayBuffer());
  if (plain.byteLength < 1_024) return new Response(plain, { status: response.status, headers }); // 출처: below one packet packing saves nothing
  let body = tag ? packed.get(tag) : undefined;
  if (!body) {
    body = gzipSync(plain);
    if (tag) {
      if (packedBytes + body.byteLength > PACKED_MOST) { packed.clear(); packedBytes = 0; }
      packed.set(tag, body); packedBytes += body.byteLength;
    }
  }
  headers.set('content-encoding', 'gzip');
  headers.delete('content-length');
  return new Response(body as Uint8Array<ArrayBuffer>, { status: response.status, headers });
}

/** A file behind a sign-in is never kept, whatever its name says. `private` also tells our own service worker (sw-strategies.js). */
export function neverKept(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('cache-control', `private, ${NEVER_KEEP}`);
  headers.delete('etag');
  return new Response(response.body, { status: response.status, headers });
}

const EARLIER_MOST = 20; // 출처: HQ installs about once an hour, so a window left open over a working day still finds its files
const earlierOf = new Map<string, readonly string[]>();

/** The page builds that ran here before this one: older generations beside it, and the other installed versions. Newest first. */
export function earlierBuilds(staticDir: string): readonly string[] {
  let root = staticDir;
  try { root = realpathSync(staticDir); } catch { /* the caller answers «not here» */ }
  const known = earlierOf.get(root); // by the build itself: `out` can be pointed at a newer one while this runs
  if (known) return known;
  const found: Array<{ dir: string; at: number }> = [];
  const add = (dir: string) => { try { const real = realpathSync(dir); found.push({ dir: real, at: statSync(real).mtimeMs }); } catch { /* cleaned away */ } };
  const beside = dirname(root);
  const inGenerations = basename(beside) === '.pwa-generations';
  try { if (inGenerations) for (const name of readdirSync(beside)) if (!name.startsWith('.')) add(join(beside, name)); } catch { /* none */ }
  const app = inGenerations ? dirname(beside) : beside;
  const tail = join('node_modules', 'elanous', 'apps', 'pwa');
  if (app.endsWith(sep + tail)) {
    const version = app.slice(0, -tail.length - 1);
    try { if (basename(dirname(version)) === 'versions') for (const name of readdirSync(dirname(version))) add(join(dirname(version), name, tail, 'out')); } catch { /* none */ }
  }
  const list = [...new Map(found.filter((f) => f.dir !== root).sort((a, b) => b.at - a.at).map((f) => [f.dir, f.dir])).keys()].slice(0, EARLIER_MOST);
  if (existsSync(root)) earlierOf.set(root, list);
  return list;
}

/** A window opened before the update still asks for its own build's files. Only names under the build folder are looked for. */
export function earlierBuildFile(pathname: string, staticDir: string): string | undefined {
  if (!isHashedBuildFile(pathname) || /[%\\\0]/.test(pathname) || pathname.split('/').includes('..')) return undefined;
  for (const dir of earlierBuilds(staticDir)) {
    try {
      const file = realpathSync(join(dir, pathname.slice('/app/'.length)));
      if (file.startsWith(dir + sep) && statSync(file).isFile()) return file;
    } catch { /* not in this one */ }
  }
  return undefined;
}
