// DESKTOP-SHELL-1 scene 6 (0.4.3 · 내부 문서 `DESKTOP-APP` §5 1주 #6) — E4 proof.
//
// The terminal's WASM rides the Nexus static export and survives a daemon down → up:
//   a. the export layout `nexus build` produces (out/libghostty/* copied from apps/pwa/public, plus the
//      /term route) is served by the real Nexus static handler at /app/libghostty/ghostty-vt.wasm with a
//      streaming-compatible MIME type and the pinned bytes (sha256 = BUILD_RECORD)
//   b. while the daemon is down the browser loader fails (the screen keeps its «connection failed» state),
//      and once it is back the SAME loader call succeeds — the failed promise is not cached — and the
//      terminal draws a literal grid from the served artifact
// The real `nexus build` receipt (minim5) for the same head is attached to the PR.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleStaticAppRequest } from '../src/nexus/api/static-app';
import { loadGhosttyRuntime } from '../apps/pwa/src/components/terminal/ghostty/core';
import { GhosttyTerminal } from '../apps/pwa/src/components/terminal/ghostty/terminal';

const PUBLIC_LIBGHOSTTY = join(import.meta.dir, '..', 'apps', 'pwa', 'public', 'libghostty');
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); });

function nexus(staticDir: string) {
  let server: Server | undefined;
  let port = 0;
  return {
    async up(): Promise<void> {
      server = createServer((request, response) => {
        const asset = handleStaticAppRequest(new URL(request.url ?? '/', `http://127.0.0.1:${port}`), { staticDir });
        response.writeHead(asset.status, Object.fromEntries(asset.headers.entries()));
        void asset.arrayBuffer().then(body => response.end(Buffer.from(body)));
      });
      await new Promise<void>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(port, '127.0.0.1', () => {
          const address = server!.address();
          if (address && typeof address !== 'string') port = address.port;
          resolve();
        });
      });
    },
    async down(): Promise<void> {
      const current = server;
      server = undefined;
      if (current?.listening) await new Promise<void>(resolve => { current.closeAllConnections?.(); current.close(() => resolve()); });
    },
    url: (path: string) => `http://127.0.0.1:${port}${path}`,
  };
}

function stagedExport(): string {
  const root = mkdtempSync(join(tmpdir(), 'desktop-shell-scene6-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const out = join(root, 'out');
  // What `next build` (output: 'export') does with apps/pwa/public/libghostty and the /term page.
  cpSync(PUBLIC_LIBGHOSTTY, join(out, 'libghostty'), { recursive: true });
  mkdirSync(join(out, 'term'), { recursive: true });
  writeFileSync(join(out, 'term', 'index.html'), '<!doctype html><title>Terminal</title>');
  return out;
}

describe('DESKTOP-SHELL-1 scene 6 — WASM in the export, daemon down → up', () => {
  test('a. Nexus serves the pinned artifact and the /term route from the export', async () => {
    const server = nexus(stagedExport());
    cleanups.push(() => server.down());
    await server.up();
    const wasm = await fetch(server.url('/app/libghostty/ghostty-vt.wasm'));
    expect(wasm.status).toBe(200);
    expect(wasm.headers.get('content-type')).toBe('application/wasm');
    const bytes = new Uint8Array(await wasm.arrayBuffer());
    expect(createHash('sha256').update(bytes).digest('hex')).toBe('7d59a33218ebf85d4b1e6264e66e3a7801b631fd4d8a59a6377ad885f4f83817');
    expect((await fetch(server.url('/app/libghostty/VERSION')).then(r => r.text())).trim()).toBe('1.0.2');
    const term = await fetch(server.url('/app/term/'));
    expect(term.status).toBe(200);
    expect(await term.text()).toContain('<title>Terminal</title>');
  });

  test('b. loader fails while the daemon is down, then the same call succeeds once it is back', async () => {
    const server = nexus(stagedExport());
    cleanups.push(() => server.down());
    await server.up();
    const url = server.url('/app/libghostty/ghostty-vt.wasm');
    await server.down();
    await expect(loadGhosttyRuntime(url)).rejects.toThrow();
    await server.up();
    const runtime = await loadGhosttyRuntime(url);
    expect(runtime.version).toBe('1.0.2');
    const term = new GhosttyTerminal({ runtime: Promise.resolve(runtime), cols: 8, rows: 2 });
    cleanups.push(() => term.dispose());
    term.write('\x1b[32mup\x1b[0m again');
    await term.whenReady();
    const snap = term.snapshot()!;
    expect(snap.rowData.map(r => r.text)).toEqual(['up again', '']);
    expect(snap.rowData[0]!.cells[0]!.foreground).toEqual({ r: 181, g: 189, b: 104 });
  });
});
