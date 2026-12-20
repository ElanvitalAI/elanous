// PREGATE-RUNTIME-DRIFT-P0 (0.4.20 · P0) — the pregate that actually runs is a hand copy (seat-state/RES/tools/pregate.py
// under ~/elanous-hq) while the repo's main moved on: 12-18 audit — runtime 143KB vs main 170KB, so #47182 core-proof ·
// #47137 · #47626 (customer-name fail-open security repair) never reached the runtime and 32 scene-less PRs went GREEN.
// S: nobody noticed for days — nothing compared the runtime to main.
// A: one pure comparison — each runtime file's sha256 against the same path's blob on main. Same = ok · different = drift ·
//    absent at runtime = runtime-missing · main unreadable = unmeasured (never ok: an unread main is not «no drift»).
// The deploy itself stays with the rail (the cell: no hand sync — HQ-only logic not yet in main would be lost).
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type DriftState = 'same' | 'drift' | 'runtime-missing' | 'unmeasured';
export interface DriftRow { readonly file: string; readonly state: DriftState; readonly runtime: string | null; readonly main: string | null; readonly why?: string }
export interface DriftReport { readonly ok: boolean; readonly rows: readonly DriftRow[]; readonly line: string }

/** The repo path of the runtime tools (the runtime dir mirrors it). */
export const RUNTIME_TOOLS_REPO_DIR = 'seat-state/RES/tools';

const sha = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex').slice(0, 16);

/** origin's main tip as an exact commit in `repo` (ls-remote sha · fetched when absent) — never a local `main`, which in a shared
 *  bare repo can be months old (msb1 12-19: refs/heads/main = 11-12 without the tools file), and never FETCH_HEAD, which any
 *  other hand's fetch rewrites. Throws when origin cannot be read (the report is then unmeasured, never ok). */
export function originMainSha(repo: string): string {
  const ls = spawnSync('git', ['-C', repo, 'ls-remote', 'origin', 'refs/heads/main'], { encoding: 'utf8', timeout: 60_000 });
  const sha = ls.status === 0 ? /^([0-9a-f]{40})\s/.exec(ls.stdout)?.[1] : undefined;
  if (!sha) throw new Error(`origin main unreadable from ${repo}`);
  if (spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]).status !== 0) {
    spawnSync('git', ['-C', repo, 'fetch', '-q', 'origin', 'main'], { timeout: 300_000 });
    if (spawnSync('git', ['-C', repo, 'cat-file', '-e', `${sha}^{commit}`]).status !== 0) throw new Error(`origin main ${sha.slice(0, 12)} not fetched`);
  }
  return sha;
}

/** main's blob for one tools file · null = absent on main · throws = unreadable (git failed). */
export function gitMainReader(repo: string, ref: string): (file: string) => Buffer | null {
  return (file) => {
    const r = spawnSync('git', ['-C', repo, 'cat-file', '-e', `${ref}:${RUNTIME_TOOLS_REPO_DIR}/${file}`]);
    if (r.status !== 0) {
      const ok = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      if (ok.status !== 0) throw new Error(`ref ${ref} unreadable in ${repo}`);
      return null;
    }
    const b = spawnSync('git', ['-C', repo, 'show', `${ref}:${RUNTIME_TOOLS_REPO_DIR}/${file}`], { maxBuffer: 64 * 1024 * 1024 });
    if (b.status !== 0) throw new Error(`git show failed for ${file}`);
    return b.stdout as Buffer;
  };
}

export function pregateRuntimeDrift(input: { runtimeDir: string; files: readonly string[]; readMain: (file: string) => Buffer | null }): DriftReport {
  const rows: DriftRow[] = input.files.map((file) => {
    let main: string | null;
    try {
      const blob = input.readMain(file);
      if (blob === null) return { file, state: 'unmeasured', runtime: null, main: null, why: 'absent on main' };
      main = sha(blob);
    } catch (e) {
      return { file, state: 'unmeasured', runtime: null, main: null, why: e instanceof Error ? e.message : String(e) };
    }
    const path = join(input.runtimeDir, file);
    if (!existsSync(path)) return { file, state: 'runtime-missing', runtime: null, main };
    let runtime: string;
    try { runtime = sha(readFileSync(path)); } catch (e) {
      return { file, state: 'unmeasured', runtime: null, main, why: e instanceof Error ? e.message : String(e) };
    }
    return { file, state: runtime === main ? 'same' : 'drift', runtime, main };
  });
  const ok = rows.length > 0 && rows.every((r) => r.state === 'same');
  const bad = rows.filter((r) => r.state !== 'same');
  const line = ok
    ? `pregate runtime = main (${rows.length} files)`
    : `pregate runtime ≠ main: ${bad.map((r) => `${r.file} ${r.state}${r.state === 'drift' ? ` ${r.runtime}≠${r.main}` : ''}`).join(' · ')}`;
  return { ok, rows, line };
}
