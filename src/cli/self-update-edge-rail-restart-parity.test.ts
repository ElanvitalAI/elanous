// PKG-IMPORT-CLOSURE-RELATIVE-FAILOPEN-FU (#46857 post-land review) — runEdgeRailUpdate's prechecks and restartEdgeRail ask ONE
// judgement (railRestartBlocked): `allowLiveRestart: false` refuses BEFORE the install (no half-applied rail: `current` switched and then
// the restart refused) · `allowLiveRestart: true` is not refused up front when the restart itself would run.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railRestartBlocked, restartEdgeRail, runEdgeRailUpdate, type SelfUpdateDeps } from './self-update.js';

const INSTALLED = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'edge-rail-parity-'));
  const root = join(dir, 'install'); const checkout = join(dir, 'checkout'); const state = join(dir, 'state');
  const name = '0.4.18-aaaaaaaaaaaa';
  mkdirSync(join(root, 'versions', name, 'node_modules', 'elanous', 'bin'), { recursive: true });
  writeFileSync(join(root, 'versions', name, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '');
  symlinkSync(`versions/${name}`, join(root, 'current'));
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  writeFileSync(join(checkout, 'scripts', 'install.sh'), '');
  mkdirSync(state, { recursive: true });
  writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.4.18', versionDir: `versions/${name}`, commit: INSTALLED, source: checkout }));
  const git: NonNullable<SelfUpdateDeps['git']> = (_cwd, args) => {
    const a = args.join(' ');
    if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: checkout, stderr: '' };
    if (a === 'rev-parse --verify main' || a === 'rev-parse --verify HEAD') return { status: 0, stdout: MAIN, stderr: '' };
    return { status: 0, stdout: '', stderr: '' };   // diff --quiet · ls-files --others · log
  };
  return { dir, root, checkout, state, git };
}

async function run(allowLiveRestart: boolean | undefined) {
  const f = fixture();
  const installs: unknown[] = [];
  try {
    const r = await runEdgeRailUpdate({ auto: true, seat: 'OP', quietWindow: true, from: f.checkout, json: true } as never, {
      installRoot: f.root, stateDir: f.state, git: f.git, out: { log: () => {}, error: () => {} },
      ...(allowLiveRestart === undefined ? {} : { allowLiveRestart }),
      edgeRailConfig: () => ({}),
      installEdgeRail: async (opts: unknown) => { installs.push(opts); return { exitCode: 1, installedVersion: null, decision: null, restarted: false, reason: 'sim installer stop' }; },
    } as SelfUpdateDeps);
    return { reason: r.reason, installs: installs.length };
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
}

test('one judgement: the precheck and restartEdgeRail agree for every allowLiveRestart × env', async () => {
  for (const allowLiveRestart of [true, false, undefined]) {
    for (const env of [{ NODE_ENV: 'test' }, {}] as NodeJS.ProcessEnv[]) {
      const blocked = railRestartBlocked({ ...(allowLiveRestart === undefined ? {} : { allowLiveRestart }) }, env);
      expect(blocked).toBe(allowLiveRestart === false || (allowLiveRestart !== true && env.NODE_ENV === 'test'));
    }
  }
  expect(railRestartBlocked({ allowLiveRestart: false, restartEdgeRail: async () => true })).toBe(false); // an injected restart is the restart
  expect(await restartEdgeRail({ allowLiveRestart: false }, '/nowhere')).toBe(false);
});

test('allowLiveRestart false: refused before the install (never a half-applied rail) — even where the env would allow it', async () => {
  const saved = { NODE_ENV: process.env.NODE_ENV, ELANOUS_TEST_HOME: process.env.ELANOUS_TEST_HOME };
  delete process.env.NODE_ENV; delete process.env.ELANOUS_TEST_HOME;
  try {
    expect(await run(false)).toEqual({ reason: 'live restart blocked', installs: 0 });
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('allowLiveRestart true in a test env: not refused up front — it reaches the installer like the restart would', async () => {
  expect(await run(true)).toEqual({ reason: 'sim installer stop', installs: 1 });
  expect(await run(undefined)).toEqual({ reason: 'live restart blocked', installs: 0 });   // the test env still blocks by default
});

test('the automatic rail compiles the version it installed, once, and only when that version is up (ELN-COMPILED-AUTO-RAIL)', async () => {
  for (const up of [true, false]) {
    const f = fixture(), compiled: string[] = [];
    try {
      const next = '0.4.18-bbbbbbbbbbbb';
      const r = await runEdgeRailUpdate({ auto: true, seat: 'OP', quietWindow: true, from: f.checkout, json: true } as never, {
        installRoot: f.root, stateDir: f.state, git: f.git, out: { log: () => {}, error: () => {} }, edgeRailConfig: () => ({}),
        compileCli: (root: string) => { compiled.push(root); }, restartEdgeRail: async () => true, triggerRegisterRunner: () => ({ status: 0, stdout: '', stderr: '' }),
        verifyRestart: async () => ({ ok: up, daemonSha: up ? MAIN : null }),
        installEdgeRail: async () => {
          mkdirSync(join(f.root, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
          writeFileSync(join(f.root, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '');
          unlinkSync(join(f.root, 'current')); symlinkSync(`versions/${next}`, join(f.root, 'current'));
          writeFileSync(join(f.root, 'install.json'), JSON.stringify({ version: '0.4.18', versionDir: `versions/${next}`, commit: MAIN, source: f.checkout }));
          return { exitCode: 0, installedVersion: next, decision: null, restarted: false, reason: 'installed' };
        },
      } as unknown as SelfUpdateDeps);
      expect(r.exitCode).toBe(up ? 0 : 1);
      expect(compiled).toEqual(up ? [f.root] : []);
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});
