// WIN-RUST-PATH-REFRESH-NOTICE — a tool installed by `doctor --add rust` (or any user-scope installer) writes
// HKCU\Environment Path, but a process started before the install keeps the PATH it was born with. The app's
// terminal sessions are spawned by that long-lived process, so each new session re-reads the user PATH and
// appends the entries it is missing — the same thing a fresh Windows terminal would see.
import { spawnSync } from 'node:child_process';
import shellProfiles from '../../graphs/policies/shell-profiles.yaml';
import { legacyPowerShell, windowsPowerShellEnv } from './win-powershell-child.cjs';

type Env = Readonly<Record<string, string | undefined>>;

const readScript = [
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  // .NET expands REG_EXPAND_SZ entries (%USERPROFILE%\.cargo\bin) for the User target.
  "[Console]::Write([Environment]::GetEnvironmentVariable('Path','User'))",
].join('; ');

/** HKCU\Environment Path, expanded — null when it cannot be read. */
export function readWindowsUserPath(env: Env = process.env): string | null {
  const exe = legacyPowerShell(env);
  const timeout = Math.max(1, Number((shellProfiles as { powershell_child?: { probe_timeout_ms?: number } }).powershell_child?.probe_timeout_ms) || 1);
  const r = spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', readScript],
    { encoding: 'utf8', windowsHide: true, timeout, env: windowsPowerShellEnv(exe, env as NodeJS.ProcessEnv) });
  return r.status === 0 && typeof r.stdout === 'string' ? r.stdout.trim() : null;
}

const key = (entry: string) => entry.trim().replace(/[\\/]+$/, '').toLowerCase();

export interface UserPathRefreshDeps {
  platform: NodeJS.Platform;
  readUserPath: (env: Env) => string | null;
  /** Parent env the session inherits (default `process.env`). */
  env?: Env;
}

export const liveUserPathRefresh: UserPathRefreshDeps = { platform: process.platform, readUserPath: readWindowsUserPath };

/** A user-PATH entry that names one fixed folder: drive-qualified (`C:\\…`) or UNC (`\\\\server\\share…`). Relative entries
 *  (`.` · `.\\bin` · `bin` · `C:bin` · `\\bin`) resolve against whatever the terminal's cwd is — a cwd hijack — so they are
 *  never lifted into a session PATH (OP 12-17 #47506 r1 · same rule as #47470 whereNode). */
export function isFixedWinPathEntry(entry: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(entry) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(entry);
}

export interface UserPathRefresh {
  overlay: Record<string, string>;
  /** Relative user-PATH entries that were not lifted (see {@link isFixedWinPathEntry}). */
  skippedRelative: string[];
}

/** Env overlay that appends user-PATH entries the parent PATH lacks. Empty when nothing is new or off Windows.
 *  The overlay reuses the parent's own PATH key spelling (`Path` on Windows) so the child never gets two. */
export function userPathRefresh(parent: Env, deps: UserPathRefreshDeps = liveUserPathRefresh): UserPathRefresh {
  if (deps.platform !== 'win32') return { overlay: {}, skippedRelative: [] };
  const user = deps.readUserPath(parent);
  if (!user) return { overlay: {}, skippedRelative: [] };
  const name = Object.keys(parent).find(k => k.toLowerCase() === 'path') ?? 'Path';
  const current = (parent[name] ?? '').split(';').filter(e => e.trim());
  const seen = new Set(current.map(key));
  const added: string[] = [];
  const skippedRelative: string[] = [];
  for (const raw of user.split(';')) {
    const entry = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!entry || seen.has(key(entry))) continue;
    if (!isFixedWinPathEntry(entry)) { skippedRelative.push(entry); continue; }
    seen.add(key(entry));
    added.push(entry);
  }
  return { overlay: added.length ? { [name]: [...current, ...added].join(';') } : {}, skippedRelative };
}

export function freshUserPathOverlay(parent: Env, deps: UserPathRefreshDeps = liveUserPathRefresh): Record<string, string> {
  return userPathRefresh(parent, deps).overlay;
}

/** One diagnostic line for the relative entries a session did not lift (ko · the doctor/session wording). */
export function skippedRelativeLine(skipped: readonly string[]): string | null {
  return skipped.length ? `상대 경로 PATH 항목 ${skipped.length}개를 올리지 않았습니다 (relative user PATH entries not added: ${skipped.join(', ')})` : null;
}
