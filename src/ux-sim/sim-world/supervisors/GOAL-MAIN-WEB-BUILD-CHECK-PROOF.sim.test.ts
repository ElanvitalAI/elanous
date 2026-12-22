import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { checkMainWebBuild, webBuildPath, webBuildVerdict } from '../../../land-graph/train/main-web-build.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const A = 'a'.repeat(40), B = 'b'.repeat(40);

function world(files: string[] | null, rc: number | null = 0) {
  const root = mkdtempSync(join(tmpdir(), 'web-build-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const now = new Date('2026-12-22T05:00:00Z'), built: string[] = [];
  const w = { root, now, built, files, rc, advance: (min: number) => now.setTime(+now + min * 60_000),
    io: { clock: () => new Date(now), changed: () => w.files,
      build: async (head: string) => { built.push(head); return w.rc === null ? undefined : webBuildVerdict(`Type error: x\nWEB_BUILD rc=${w.rc}\n`); } } };
  return w;
}

test('a web or desktop change is built at once; shared source waits its turn; the rest never builds', async () => {
  const w = world([]);
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('green'); // nothing on file yet
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('skipped');
  w.files = ['docs/a.md'];
  w.advance(600); expect(await checkMainWebBuild(w.root, B, w.io)).toBe('skipped');
  w.files = ['apps/desktop/src/browser-control-contract.ts'];
  expect(await checkMainWebBuild(w.root, B, w.io)).toBe('green');
  w.files = ['src/kit/compute-grant/spot-run.ts'];
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('skipped');
  w.advance(60); expect(await checkMainWebBuild(w.root, A, w.io)).toBe('green');
});

test('a red build is one open failure naming the error; the repair closes it without waiting', async () => {
  const w = world([], 1);
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('red');
  const open = () => failures(w.root).filter(r => !r.closed && r.ref === 'main-web-build');
  expect(open()).toHaveLength(1);
  expect(open()[0]!.evidence).toContain('Type error: x');
  w.files = ['src/repair.ts']; w.rc = 0; w.advance(1);
  expect(await checkMainWebBuild(w.root, B, w.io)).toBe('green');
  expect(open()).toHaveLength(0);
});

test('a build that did not run is no verdict and is tried again later', async () => {
  const w = world([], null);
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('unmeasured');
  expect(failures(w.root)).toHaveLength(0);
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('skipped');
  w.rc = 0; w.advance(11);
  expect(await checkMainWebBuild(w.root, A, w.io)).toBe('green');
});

test('the main check that serve runs starts the web build and a red one leaves the main verdict alone', async () => {
  const w = world([], 1); w.advance(1000);
  let done!: () => void; const built = new Promise<void>(r => { done = r; });
  const stop = serveMainStatus(w.root, { clock: w.io.clock, ready: () => false, check: async () => undefined,
    gate: { tip: () => A } as never, web: { ...w.io, build: async head => { const r = await w.io.build(head); setTimeout(done, 50); return r; } } });
  await built; await stop();
  expect(w.built).toEqual([A]);
  expect(JSON.parse(readFileSync(webBuildPath(w.root), 'utf8'))).toMatchObject({ commit: A, ok: false });
});
