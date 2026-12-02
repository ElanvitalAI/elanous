// kit/pin-liveness/preserve — END-STATE-DEVICE: preserve-then-dispose for the git kinds. The archive ref (git.ts) keeps the
// unique work INSIDE the repository; this adds the two files that survive the repository too — the uncommitted patch of a
// dirty worktree and a bundle of every unpushed commit — and refuses the destructive door until both are on disk.
//
// S: the executor archived to refs/pin-archive/… and then removed — the patch / bundle the end state promises («uncommitted
//    patch · unpushed bundle») did not exist, so nothing outside the repository could restore an abandoned tree.
// C: no destructive disposal before the preservation succeeded · a failed write keeps the original (the executor's
//    kept-archive-failed) · a restart reuses the files it already wrote.
// Q: how does a git port get «preserve, then dispose» without changing its own archive / door?
// A: `preservingPort(git, port, opts)` — wraps `archive` (ref first, then bundle, then patch · each verified before it is
//    renamed into place) and `dispose` (re-checks the files exist and verify before the inner door runs).
//
// 세 얼굴: 관측 = `preservedFilesOf(dir, archiveRef)` (the two paths of one archive) / 판단 근거 = `rev-list --count <archive>
//          --not <base>` (unpushed → bundle) ⊕ `diff <patchBase> <archive>` (uncommitted → patch) / 수복과 인계 = the inner
//          port's door, only after both files verify.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DisposePort, ExecPlan } from './dispose.js';
import type { GitRunner } from './git.js';

export interface PreserveOptions<T> {
  /** Where the bundle / patch files go (outside the repository the pin lives in). */
  readonly dir: string;
  /** The ref unique work is measured against (refs/heads/main) — commits reachable from it are not bundled. */
  readonly base: string;
  /** The commit an uncommitted patch is taken against (a dirty worktree's HEAD) · null / absent = nothing uncommitted. */
  readonly patchBase?: (t: T) => string | null;
}
export interface PreservedFiles { readonly bundle: string; readonly patch: string }

const slug = (ref: string): string => ref.replace(/^refs\//, '').replace(/[^A-Za-z0-9._-]+/g, '_');
/** The two files one archive ref is preserved into. */
export const preservedFilesOf = (dir: string, archiveRef: string): PreservedFiles => ({ bundle: join(dir, `${slug(archiveRef)}.bundle`), patch: join(dir, `${slug(archiveRef)}.patch`) });

const must = (r: { ok: boolean; out: string; err: string }, what: string): string => { if (!r.ok) throw new Error(`${what}: ${r.err.split('\n')[0] || 'failed'}`); return r.out; };

interface Needs { readonly oid: string; readonly unpushed: number; readonly patch: string | null }
function needsOf<T>(git: GitRunner, t: T, archived: string, opts: PreserveOptions<T>): Needs {
  const oid = must(git(['rev-parse', '--verify', `${archived}^{commit}`]), 'archive readback');
  const unpushed = Number(must(git(['rev-list', '--count', archived, '--not', opts.base]), 'rev-list'));
  if (!Number.isSafeInteger(unpushed)) throw new Error('unpushed count unreadable');
  const from = opts.patchBase?.(t) ?? null;
  const diff = from ? must(git(['diff', '--binary', from, archived]), 'diff') : '';
  return { oid, unpushed, patch: diff ? `${diff}\n` : null };
}

const bundleHolds = (git: GitRunner, file: string, archived: string, oid: string): boolean => {
  if (!existsSync(file) || !git(['bundle', 'verify', '--quiet', file]).ok) return false;
  const heads = git(['bundle', 'list-heads', file, archived]);
  return heads.ok && heads.out.split('\n').some((l) => l.startsWith(`${oid} `));
};

/** Write (or reuse) the bundle and the patch of one archive. Throws when a file cannot be written or does not verify. */
export function preserveArchive<T>(git: GitRunner, t: T, archived: string, opts: PreserveOptions<T>): PreservedFiles {
  const files = preservedFilesOf(opts.dir, archived);
  const need = needsOf(git, t, archived, opts);
  mkdirSync(opts.dir, { recursive: true });
  if (need.unpushed > 0 && !bundleHolds(git, files.bundle, archived, need.oid)) {
    const tmp = `${files.bundle}.tmp`;
    rmSync(tmp, { force: true });
    try {
      must(git(['bundle', 'create', tmp, archived, '--not', opts.base]), 'bundle create');
      if (!bundleHolds(git, tmp, archived, need.oid)) throw new Error('bundle verify: the bundle does not hold the archive');
      renameSync(tmp, files.bundle);
    } finally { rmSync(tmp, { force: true }); }
  }
  if (need.patch !== null && !(existsSync(files.patch) && readFileSync(files.patch, 'utf8') === need.patch)) {
    const tmp = `${files.patch}.tmp`;
    try {
      writeFileSync(tmp, need.patch);
      if (readFileSync(tmp, 'utf8') !== need.patch) throw new Error('patch readback differs');
      renameSync(tmp, files.patch);
    } finally { rmSync(tmp, { force: true }); }
  }
  return files;
}

/** The files a dispose needs before its door runs — a missing or unverifiable one is named. */
export function preservationGap<T>(git: GitRunner, t: T, archived: string, opts: PreserveOptions<T>): string | null {
  const files = preservedFilesOf(opts.dir, archived);
  const need = needsOf(git, t, archived, opts);
  if (need.unpushed > 0 && !bundleHolds(git, files.bundle, archived, need.oid)) return `bundle missing or unverifiable (${need.unpushed} unpushed)`;
  if (need.patch !== null && !(existsSync(files.patch) && readFileSync(files.patch, 'utf8') === need.patch)) return 'uncommitted patch missing or stale';
  return null;
}

/** A git port whose archive also writes the bundle ⊕ patch, and whose door refuses until both are on disk. */
export function preservingPort<T, P extends ExecPlan>(git: GitRunner, port: DisposePort<T, P>, opts: PreserveOptions<T>): DisposePort<T, P> {
  const inner = port.archive;
  return {
    ...port,
    ...(inner ? {
      archive: (t: T, p: P, earlier: string | null): string => {
        const archived = inner(t, p, earlier);
        preserveArchive(git, t, archived, opts);
        return archived;
      },
    } : {}),
    dispose: (t, p, archived) => {
      if (archived) {
        const gap = preservationGap(git, t, archived, opts);
        if (gap) throw new Error(`preservation not on disk — refused: ${gap}`);
      }
      return port.dispose(t, p, archived);
    },
  };
}
