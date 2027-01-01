import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { serveMainStatus } from '../../../land-graph/train/main-refresh.js';
import { checkMainWebBuild, DESKTOP_BUILD_SCRIPT, webBuildPath, webBuildVerdict, webScreenBroken } from '../../../land-graph/train/main-web-build.js';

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

// MAIN-DESKTOP-BUILD-CHECK: on 12-24 a dependency was missing from the desktop program and main could not build it; nothing said so.
test('serve builds the desktop program too: red opens its own failure with a P0 goal, and the rail still installs', async () => {
  const w = world(['src/a.ts'], 0); w.advance(5000);
  const desktop: string[] = []; let rc = 1, tip = A;
  const round = async () => {
    let done!: () => void; const built = new Promise<void>(r => { done = r; });
    const stop = serveMainStatus(w.root, { clock: w.io.clock, ready: () => false, check: async () => undefined, gate: { tip: () => tip } as never, web: w.io,
      desktop: { ...w.io, build: async (head: string) => { desktop.push(head); setTimeout(done, 80); return webBuildVerdict(`error: Could not resolve: "ffmpeg-static"\nDESKTOP_BUILD rc=${rc}\n`); } } });
    await built; await stop();
  };
  await round();
  const open = () => failures(w.root).filter(r => !r.closed && r.ref !== 'fleet-capacity');
  expect(open().map(r => [r.ref, r.priority, r.goalId])).toEqual([['main-desktop-build', 'P0', 'MAIN-BROKEN-DESKTOP-BUILD-AAAAAAAAAAAA']]);
  expect(open()[0]!.evidence).toContain('ffmpeg-static');
  const same = (older: string, newer: string) => older === newer;
  expect([webScreenBroken(w.root, A, same), webScreenBroken(w.root, A, same, 'desktop')]).toEqual([false, true]);
  // The next shared change is built at once, a minute later: the web screen waits an hour for the same change.
  w.advance(1); rc = 0; tip = B;
  await round();
  expect([desktop, w.built, open().length]).toEqual([[A, B], [A], 0]);
  expect(webScreenBroken(w.root, B, same, 'desktop')).toBe(false);
});

test('a change that the desktop program is not made from does not build it, and its commit counts as built only after a green one', async () => {
  const w = world([]), row = () => JSON.parse(readFileSync(webBuildPath(w.root, 'desktop'), 'utf8')) as { commit: string; ok: boolean };
  await checkMainWebBuild(w.root, A, w.io, 'desktop'); w.advance(600);
  w.files = ['docs/a.md', 'apps/pwa/src/x.tsx'];
  expect([await checkMainWebBuild(w.root, B, w.io, 'desktop'), row().commit, row().ok]).toEqual(['skipped', B, true]);
  w.files = ['bun.lock']; w.rc = 1;
  expect([await checkMainWebBuild(w.root, A, w.io, 'desktop'), w.built.length]).toEqual(['red', 2]);
  w.files = ['docs/a.md'];
  expect([await checkMainWebBuild(w.root, B, w.io, 'desktop'), row().commit, row().ok]).toEqual(['skipped', A, false]);
});

test('the script that runs on the server: a lock file that does not match is red, a failed download is no verdict, a build without its program or with one that does not start is red', () => {
  const home = mkdtempSync(join(tmpdir(), 'desktop-script-')); cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, '.bun/bin'), { recursive: true }); mkdirSync(join(home, 'tree/apps/desktop'), { recursive: true });
  writeFileSync(join(home, 'tree/apps/desktop/package.json'), '{}');
  const tar = spawnSync('tar', ['cf', '-', '-C', join(home, 'tree'), '.']).stdout;
  const run = (install: string, build: string, start = 'exit 0') => {
    writeFileSync(join(home, '.bun/bin/bun'), `#!/bin/sh\nif [ "$1" = install ]; then ${install}; elif [ "$1" = run ]; then ${build}; else ${start}; fi\n`, { mode: 0o755 });
    return webBuildVerdict(spawnSync('bash', ['-c', DESKTOP_BUILD_SCRIPT], { input: tar, env: { ...process.env, HOME: home }, encoding: 'utf8' }).stdout)?.rc;
  };
  const made = 'mkdir -p dist; echo x > dist/main.js';
  expect([run('exit 0', made), run('exit 0', 'exit 0'), run('exit 0', 'exit 3'),
    run('echo "error: lockfile had changes, but lockfile is frozen"; exit 1', made), run('echo "error: ConnectionRefused"; exit 1', made)]).toEqual([0, 1, 3, 1, undefined]);
  // It compiles, but the start that every real build makes first does not load it.
  const start = (line: string) => run('exit 0', made, `echo "[boot-smoke] ${line}"; exit 1`);
  expect([start('FAIL · node · no load mark (exit 1) Elanous did not start'), start('FAIL · node · ERR_INVALID_ARG_TYPE · path'),
    start('FAIL · none · boot-smoke runtime missing: node/electron'), start('FAIL · node · no load mark (exit SIGTERM) '),
    start('FAIL · electron-as-node · no load mark (exit 127) electron: error while loading shared libraries: libatk-1.0.so.0: cannot open shared object file')]).toEqual([1, 1, 0, 0, 0]);
});
