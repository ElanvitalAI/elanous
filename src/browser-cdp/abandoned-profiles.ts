// CDP-IDLE-CLOSE — the headless Chrome this process starts: how long it may sit unused, and the profile folders that dead owners left behind.
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

const policyFile = (): string => join(policiesDir(), 'orphan-headless-browser.yaml');
/** `mkdtemp(<tmp>/elanous-cdp-)` — the only name this module may remove. */
const PROFILE = /^elanous-cdp-[A-Za-z0-9]{6}$/u;

function positive(key: string): number {
  const value = Number((parse(readFileSync(policyFile(), 'utf8')) as Record<string, unknown>)[key]);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`orphan-headless-browser.yaml: ${key} must be > 0`);
  return value;
}

/** A Chrome nobody asked anything of for this long is closed by the process that holds it. */
export const idleCloseMs = (): number => positive('idle_close_minutes') * 60_000;

const commandLines = (): string => execFileSync('ps', ['-ww', '-axo', 'command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** Remove old profile folders in `dir` that no running process names. An unreadable process table removes nothing. Returns what went. */
export function sweepAbandonedProfiles(dir: string, deps: { readonly commands?: () => string; readonly now?: number } = {}): string[] {
  const gone: string[] = [];
  try {
    const oldMs = positive('abandoned_profile_hours') * 3_600_000, now = deps.now ?? Date.now();
    const old = readdirSync(dir).filter((name) => {
      if (!PROFILE.test(name)) return false;
      const stat = lstatSync(join(dir, name));
      return stat.isDirectory() && now - stat.mtimeMs > oldMs;
    });
    if (old.length === 0) return gone;
    const commands = (deps.commands ?? commandLines)();
    if (!commands.trim()) return gone;
    for (const name of old) {
      if (commands.includes(name)) continue;
      rmSync(join(dir, name), { recursive: true, force: true });
      gone.push(name);
    }
  } catch { /* the sweep never stops a browser from starting */ }
  return gone;
}
