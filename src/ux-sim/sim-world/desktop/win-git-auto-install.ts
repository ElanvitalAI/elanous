// DOCTOR-GIT-AUTO-INSTALL scenes — a clean Windows account (no Git) opens Elanous: the app's MinGit lands in
// %LOCALAPPDATA%\Elanous\git, its cmd folder goes on the user PATH, and the next app started (Codex desktop) resolves git.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { win32 } from 'node:path';
import { ensureGitOnLaunch } from '../../../../apps/desktop/src/win-user-git-launch.js';
import { ensureWinUserGit, type WinUserGitDeps } from '../../../platform/win-user-git.js';
import { fakeEnv } from '../../simkit/fake-env.js';
import type { SimWorldScenario } from '../types.js';

const LOCAL = 'C:\\Users\\kd\\AppData\\Local';
const RESOURCES = `${LOCAL}\\Programs\\Elanous\\resources`;
const BUNDLED = `${RESOURCES}\\mingit`;
const CMD = `${LOCAL}\\Elanous\\git\\cmd`;

/** A Windows account: files on disk, the registry user PATH, and what a newly started app (Codex) sees. */
function pc(opts: { files?: string[]; online?: boolean; failFirst?: boolean } = {}) {
  const files = new Set(opts.files ?? []);
  let userPath = `${LOCAL}\\Microsoft\\WindowsApps`;
  let fetches = 0;
  const bytes = new TextEncoder().encode('MinGit');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const env = fakeEnv({ LOCALAPPDATA: LOCAL, SystemRoot: 'C:\\Windows', PATH: `C:\\Windows\\System32;${BUNDLED}\\cmd` });
  const moveTree = (from: string, to: string, keep: boolean) => {
    for (const f of [...files]) if (f.startsWith(from + '\\')) { if (!keep) files.delete(f); files.add(to + f.slice(from.length)); }
  };
  const deps = (over: Partial<WinUserGitDeps>): WinUserGitDeps => ({
    ...over, env: over.env ?? env, exists: p => files.has(p), smoke: exe => files.has(exe), mkdir: () => {}, writeFile: () => {},
    copyDir: (from, to) => moveTree(from, to, true), move: (from, to) => moveTree(from, to, false),
    remove: p => { for (const f of [...files]) if (f.startsWith(p + '\\')) files.delete(f); },
    extract: (_a, into) => { files.add(`${into}\\cmd\\git.exe`); return true; },
    pin: { url: 'https://github.com/git-for-windows/git/releases/download/MinGit.zip', sha256: sha },
    fetchArchive: async () => {
      fetches += 1;
      if (!opts.online || (opts.failFirst && fetches === 1)) throw new Error('offline');
      return new Response(bytes);
    },
    ensurePath: dir => { if (!userPath.split(';').includes(dir)) userPath = `${userPath};${dir}`; return { ok: true }; },
  });
  /** Codex desktop starts after the change: it resolves git from the user PATH (explorer refreshed by WM_SETTINGCHANGE). */
  const codexFindsGit = () => userPath.split(';').some(dir => files.has(win32.join(dir, 'git.exe')));
  return { files, deps, env, codexFindsGit, fetches: () => fetches, userPath: () => userPath };
}

async function launch(world: ReturnType<typeof pc>, resourcesPath: string | undefined) {
  const cards: string[] = [];
  const result = await ensureGitOnLaunch({
    env: world.env, resourcesPath, log: () => {},
    card: async o => { cards.push(o.message); },
    ensure: d => ensureWinUserGit(world.deps({ env: d.env, bundledRoot: d.bundledRoot ?? null })),
  });
  return { result, cards };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-GIT-AUTO-INSTALL',
    title: 'Clean Windows, offline: the app sets up its MinGit for the user and Codex finds git (UAC 0 · no dialog)',
    async run(ctx) {
      const w = pc({ files: [`${BUNDLED}\\cmd\\git.exe`] });
      assert.equal(w.codexFindsGit(), false);
      const { result, cards } = await launch(w, RESOURCES);
      assert.deepEqual([result.ok, result.source, result.gitDir], [true, 'bundled', CMD]);
      assert.deepEqual(cards, []);
      assert.equal(w.fetches(), 0);
      assert.ok(w.codexFindsGit());
      // The next start only rechecks.
      assert.equal((await launch(w, RESOURCES)).result.action, 'present');
      ctx.recorder.event('git.auto.install', { source: result.source, userPath: w.userPath() });
      return { ok: true };
    },
  },
  {
    id: 'WIN-GIT-AUTO-INSTALL-EDGES',
    title: 'System Git skips · no bundle downloads with one retry · both downloads fail → one card',
    async run(ctx) {
      const sys = pc({ files: ['C:\\Program Files\\Git\\cmd\\git.exe', `${BUNDLED}\\cmd\\git.exe`] });
      sys.env.PATH = `C:\\Program Files\\Git\\cmd;${sys.env.PATH}`;
      const skipped = await launch(sys, RESOURCES);
      assert.deepEqual([skipped.result.action, skipped.result.source, sys.userPath().includes(CMD)], ['present', 'system', false]);

      const retry = pc({ online: true, failFirst: true });
      const got = await launch(retry, undefined);
      assert.deepEqual([got.result.ok, got.result.source, retry.fetches(), got.cards], [true, 'download', 2, []]);
      assert.ok(retry.codexFindsGit());

      const down = pc({ online: false });
      const failed = await launch(down, undefined);
      // ensureWinUserGit retries the download once; the launch retries the whole check once → 4 attempts, one card.
      assert.deepEqual([failed.result.ok, down.fetches(), failed.cards], [false, 4, ['Git could not be set up automatically']]);
      assert.equal(down.codexFindsGit(), false);
      ctx.recorder.event('git.auto.edges', { skipped: skipped.result.source, retried: retry.fetches() });
      return { ok: true };
    },
  },
];
