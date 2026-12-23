// DOCTOR-GIT-AUTO-INSTALL (대표 12-20 · 12-21 «git 설치를 왜 사용자가 하게 하나») — Git for the person's own Windows account.
// S: the desktop bundles MinGit (resources\mingit) but gives it only to Elanous children; the Codex desktop app (ChatGPT.exe)
//    looks for git on PATH, so a clean PC had no review panel / worktrees until the person installed Git for Windows by hand
//    (winget Git.Git = machine scope = a second UAC prompt).
// A: one user-scope copy at %LOCALAPPDATA%\Elanous\git (UAC 0) — from the app's bundled MinGit (offline) or the policy-pinned
//    MinGit archive (SHA-256 checked, one retry) — and its cmd folder on the user PATH (WM_SETTINGCHANGE, so apps started
//    afterwards see it). A git already on PATH is left alone. The copy (not the app folder itself) keeps app updates from
//    tripping over a git.exe that another app holds open.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';
import { bundledGitPolicy } from './default-shell.js';
import { tarPlace } from './tar-place.js';
import { ensureWinUserPathDir } from './win-node-install.js';

export type WinUserGitSource = 'system' | 'elanous' | 'bundled' | 'download';
export interface WinUserGitResult {
  ok: boolean;
  action: 'present' | 'installed' | 'failed';
  source?: WinUserGitSource;
  /** The folder holding git.exe that apps find on PATH. */
  gitDir?: string;
  detail: string;
}

export interface WinUserGitDeps {
  env: NodeJS.ProcessEnv;
  /** The app's MinGit (resources\mingit) · defaults to ELANOUS_BUNDLED_GIT_DIR. */
  bundledRoot?: string | null;
  exists?: (path: string) => boolean;
  /** git.exe answers (`git --version`). */
  smoke?: (gitExe: string) => boolean;
  copyDir?: (from: string, to: string) => void;
  fetchArchive?: (url: string) => Promise<Response>;
  /** Unpack the zip into the folder (tar.exe from System32). */
  extract?: (archive: string, into: string) => boolean;
  writeFile?: (path: string, bytes: Uint8Array) => void;
  move?: (from: string, to: string) => void;
  remove?: (path: string) => void;
  mkdir?: (path: string) => void;
  ensurePath?: (dir: string) => { ok: boolean; error?: string };
  /** The archive pin (defaults to graphs/policies/bundled-git.yaml). */
  pin?: { url: string; sha256: string };
  /** Download attempts (1 retry by default). */
  attempts?: number;
  /** Pause between rename tries. */
  wait?: (ms: number) => Promise<void>;
}

// Windows holds a folder for a moment after an exe inside it was written or ran (Defender scan · closing handles): the rename
// answers EPERM/EACCES/EBUSY. How long it is tried again, and the measurement behind it: graphs/policies/bundled-git.yaml.
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException | null)?.code ?? 'unknown');

const GIT_REL = 'cmd\\git.exe';

function pathDirs(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? '').split(';').map(d => d.trim().replace(/[\\/]+$/, '')).filter(Boolean);
}
const under = (dir: string, root: string | null | undefined) =>
  !!root && (dir.toLowerCase() === root.toLowerCase() || dir.toLowerCase().startsWith(root.toLowerCase().replace(/[\\/]+$/, '') + '\\'));

export function winUserGitRoot(env: NodeJS.ProcessEnv): string | null {
  const local = env.LOCALAPPDATA;
  return local && win32.isAbsolute(local) ? win32.join(local, 'Elanous', 'git') : null;
}

export async function ensureWinUserGit(deps: WinUserGitDeps): Promise<WinUserGitResult> {
  const env = deps.env;
  const exists = deps.exists ?? existsSync;
  const smoke = deps.smoke ?? ((exe: string) => spawnSync(exe, ['--version'], { stdio: 'ignore', timeout: 15_000, windowsHide: true }).status === 0);
  const bundled = deps.bundledRoot === undefined ? env.ELANOUS_BUNDLED_GIT_DIR || null : deps.bundledRoot;
  const root = winUserGitRoot(env);
  if (!root) return { ok: false, action: 'failed', detail: 'Missing Windows profile folder (LOCALAPPDATA)' };
  const ensurePath = deps.ensurePath ?? ((dir: string) => ensureWinUserPathDir(dir, { env }));
  const remove = deps.remove ?? ((p: string) => rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const move = deps.move ?? renameSync;
  const retry = bundledGitPolicy();
  // Windows frees the fresh folder by itself (measured 0.1–2.9 s); nothing tells us when, so ask again after a pause.
  const wait = deps.wait ?? ((ms: number) => new Promise<void>(done => { setTimeout(done, ms); }));
  const moveWhenFree = async (from: string, to: string): Promise<void> => {
    for (let tries = 1; ; tries += 1) {
      try { move(from, to); return; } catch (error) {
        if (tries >= retry.rename_tries || !HELD.has(codeOf(error))) throw error;
      }
      await wait(retry.rename_wait_ms);
    }
  };
  const mkdir = deps.mkdir ?? ((p: string) => { mkdirSync(p, { recursive: true }); });

  // 1) A git the person (or IT) installed stays theirs — never the app's own bundled copy that the desktop puts on PATH.
  const system = pathDirs(env).find(dir => !under(dir, bundled) && !under(dir, root) && exists(win32.join(dir, 'git.exe')));
  if (system) return { ok: true, action: 'present', source: 'system', gitDir: system, detail: `git found at ${system}` };

  const cmd = win32.join(root, 'cmd');
  const publish = (source: WinUserGitSource, action: 'present' | 'installed'): WinUserGitResult => {
    const added = ensurePath(cmd);
    if (!added.ok) return { ok: false, action: 'failed', source, gitDir: cmd, detail: `Cannot update user PATH: ${added.error ?? 'unknown'}` };
    if (!pathDirs(env).some(d => d.toLowerCase() === cmd.toLowerCase())) env.PATH = [cmd, env.PATH].filter(Boolean).join(';');
    return { ok: true, action, source, gitDir: cmd, detail: action === 'present' ? 'Elanous Git already set up' : `Git set up for this user from ${source}` };
  };
  // 2) Our copy from an earlier run: only the PATH line may be missing.
  if (exists(win32.join(root, GIT_REL)) && smoke(win32.join(root, GIT_REL))) return publish('elanous', 'present');

  // Stage next to the target, then swap in — a half copy never becomes the git apps find.
  const stage = `${root}.new`;
  const swapIn = async (source: WinUserGitSource): Promise<WinUserGitResult | null> => {
    if (!smoke(win32.join(stage, GIT_REL))) return null;
    remove(root);
    await moveWhenFree(stage, root);
    return publish(source, 'installed');
  };
  // 3) Offline: the MinGit inside this app.
  if (bundled && exists(win32.join(bundled, GIT_REL))) {
    remove(stage);
    try {
      mkdir(win32.dirname(root));
      (deps.copyDir ?? ((from, to) => cpSync(from, to, { recursive: true })))(bundled, stage);
      const done = await swapIn('bundled');
      if (done) return done;
    } catch { /* fall through to the download, which clears the stage first */ }
  }
  // 4) The pinned MinGit archive (SHA-256 from policy), one retry.
  const git = deps.pin ?? bundledGitPolicy();
  const system32 = env.SystemRoot ?? env.SYSTEMROOT;
  const extract = deps.extract ?? ((archive: string, into: string) => {
    if (!system32) return false;
    const place = tarPlace(archive, into);
    try { return spawnSync(win32.join(system32, 'System32', 'tar.exe'), ['-xf', place.archive], { cwd: place.cwd, stdio: 'ignore', timeout: 300_000, windowsHide: true }).status === 0; }
    finally { place.done(); }
  });
  let detail = 'MinGit download failed';
  for (let attempt = 1; attempt <= (deps.attempts ?? 2); attempt += 1) {
    try {
      remove(stage);
      const response = await (deps.fetchArchive ?? fetch)(git.url);
      if (!response.ok || (response.url && new URL(response.url).protocol !== 'https:')) { detail = 'MinGit download failed'; continue; }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== git.sha256) { detail = 'MinGit SHA-256 mismatch'; continue; }
      mkdir(stage);
      const archive = win32.join(stage, 'mingit.zip');
      (deps.writeFile ?? writeFileSync)(archive, bytes); // ps1-encoding: not-ps1 MinGit zip archive bytes
      if (!extract(archive, stage)) { detail = 'MinGit extraction failed'; continue; }
      remove(archive);
      const done = await swapIn('download');
      if (done) return done;
      detail = 'MinGit extracted but git did not answer';
    } catch (error) {
      detail = `MinGit download or installation failed (${codeOf(error)})`;
    }
  }
  try { remove(stage); } catch { /* a held stage folder is cleared by the next run */ }
  return { ok: false, action: 'failed', detail };
}
