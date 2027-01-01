import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { HandWtAgeDeps } from './hand-wt-age.js';
import { matchesBusyEntry } from './hygiene.js';
import { startsOf, type AskOrigin } from './origin-saved.js';
import { markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from './removed-commit-ledger.js';
import { saveMissionWork } from './mission-save.js';
import { ignoredWork } from './worktree-reclaim.js';

type Status = { status: string; updated: number };

/** Index the host's mission store once. A relaunch in the same checkout supersedes its old output. */
export function missionIndex(stateRoot: string): Map<string, Status> | null {
  try { return readMissionIndex(stateRoot); } catch { return null; }
}

function readMissionIndex(stateRoot: string): Map<string, Status> {
  const byTree = new Map<string, Status>();
  const dir = join(stateRoot, 'agent-missions');
  if (!existsSync(dir)) return byTree;
  for (const name of readdirSync(dir)) {
    if (!/^[^.]+\.json$/.test(name)) continue;
    const record = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    if (typeof record.cwd !== 'string') continue;
    const updated = Date.parse(record.updatedAt);
    const prior = byTree.get(record.cwd);
    if (prior?.status === 'running') continue;
    if (!prior || record.status === 'running' || updated >= prior.updated || !Number.isFinite(updated)) {
      byTree.set(record.cwd, { status: record.status, updated });
    }
  }
  return byTree;
}

function terminal(tree: string, born: number, record: Status | undefined): boolean {
  if (record) return record.updated >= born && ['completed', 'done', 'failed', 'cancelled', 'timeout'].includes(record.status);
  const out = tree + '.out';
  const st = lstatSync(out, { throwIfNoEntry: false });
  if (!st?.isFile() || st.mtimeMs < born) return false;
  const last = readFileSync(out, 'utf8').trimEnd().split('\n').pop();
  return last?.match(/^RESULT:\s+(\S+)\s+\S+/)?.[1] === basename(tree);
}

/** Unlike the shallow hand scan, any new file (even a deep build output) pins a mission. */
function touched(dir: string, cutoff: number): boolean {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    if (st.mtimeMs > cutoff || (st.isDirectory() && touched(path, cutoff))) return true;
  }
  return false;
}

/** A repository recorded inside this one: git compares its commit id only, so its branches and edits can be missing from a clean status
 *  or a patch. An empty folder (never checked out) holds nothing. null = git could not tell. */
export function holdsRepository(tree: string, git: HandWtAgeDeps['git']): boolean | null {
  const staged = git(['ls-files', '--stage', '-z'], tree);
  if (staged.status !== 0) return null;
  return staged.stdout.split('\0').some(row => {
    if (!row.startsWith('160000 ')) return false;   // not-policy: git's mode for a recorded repository
    try { return readdirSync(join(tree, row.slice(row.indexOf('\t') + 1))).length > 0; }
    catch (e) { return (e as NodeJS.ErrnoException).code !== 'ENOENT'; }
  });
}

/** Why a fleet checkout holds files that go with it. Files git ignores count as in a hand folder: git calls such a checkout clean. */
export function checkoutHolds(tree: string, deps: HandWtAgeDeps): string | null {
  const status = deps.git(['--no-optional-locks', 'status', '--porcelain', '-z', '--ignored=matching', '--untracked-files=all'], tree);
  if (status.status !== 0) return 'fleet-tree-unreadable';
  if (status.stdout.split('\0').some(row => row && !row.startsWith('!! '))) return 'fleet-checkout-dirty';
  const inner = holdsRepository(tree, deps.git);
  if (inner !== false) return inner ? 'nested-repository' : 'fleet-tree-unreadable';
  const ignored = ignoredWork(tree, status.stdout);
  return !ignored ? 'ignored-unreadable' : ignored.length ? 'ignored-files' : null;
}

/** A dead capsule launcher cannot vouch for mission state or for commits awaiting harvest. */
export function missionProtection(tree: string, records: ReturnType<typeof missionIndex>, deps: HandWtAgeDeps, ask: AskOrigin,
  idle?: { born: number; mtime: number; cutoff: number; capped: boolean }): string | null {
  if (!records) return 'mission-status-unreadable';
  const record = records.get(tree);
  if (record?.status === 'running') return 'mission-running';
  if (idle) {
    try {
      if (!terminal(tree, idle.born, record)) return 'mission-status-unreadable';
    } catch { return 'mission-status-unreadable'; }
    if (idle.capped) return 'run-cap';
    if (idle.mtime > idle.cutoff || touched(tree, idle.cutoff)) return 'recent';
  }
  const gitDir = join(tree, '.git');
  const entry = lstatSync(gitDir);
  if ((!entry.isDirectory() && !entry.isFile()) || existsSync(join(gitDir, 'worktrees'))) return 'mission-shared-or-unknown';
  const holds = checkoutHolds(tree, deps);
  if (holds) return holds;
  // Linked trees share their branches with the source repository. A clone loses its entire ref store.
  const origin = ask(tree, startsOf(tree, entry.isDirectory(), deps));
  return origin === 'saved' ? null : origin === 'unasked' ? 'origin-unasked' : 'mission-unpublished';
}

export function reapMissionWorktrees(o: {
  fleet: string; stateRoot?: string; records: ReturnType<typeof missionIndex>; cutoff: number; apply: boolean; cap: number;
  busy: readonly string[]; deps: HandWtAgeDeps; ask: AskOrigin; removed: string[]; removedCommits?: { folder: string; commit: string }[];
  keep: (why: string) => void; onOriginUnasked?: (folder: string) => void; mayGo: (path: string) => boolean;
  /** HQ holds every commit that would go with this folder */ atHq: (tree: string) => boolean;
  /** where this commit stays when the folder is gone */ savedAt: (tree: string, commit: string) => string | null;
  saveToOrigin: boolean; saveMaxBytes: number; originTimeoutMs: number;
}): void {
  const { fleet, deps, keep } = o;
  if (!existsSync(fleet)) return;
  if (!o.records) { keep('mission-status-unreadable'); return; }
  let batches;
  try {
    if (!lstatSync(fleet).isDirectory() || realpathSync(fleet) !== fleet) return;
    batches = readdirSync(fleet, { withFileTypes: true });
  } catch { keep('mission-status-unreadable'); return; }
  for (const batch of batches) {
    if (!batch.isDirectory() || batch.name.startsWith('.')) continue;
    if (/^fc-[a-zA-Z0-9_-]+$/u.test(batch.name) && (existsSync(join(fleet, batch.name, 'launch.pid')) || existsSync(join(fleet, batch.name, 'tree')))) continue;
    const dir = join(fleet, batch.name);
    let cells;
    try { cells = readdirSync(dir, { withFileTypes: true }); }
    catch { keep('mission-batch-unreadable'); continue; }
    for (const cell of cells) {
      if (!cell.isDirectory() || cell.name.startsWith('.')) continue;
      const tree = join(dir, cell.name);
      if (!existsSync(join(tree, '.git'))) continue;
      try {
        const st = lstatSync(tree);
        if (!st.isDirectory() || realpathSync(tree) !== tree) continue;
        if (o.busy.some(b => matchesBusyEntry(tree, b))) { keep('busy'); continue; }
        const why = missionProtection(tree, o.records, deps, o.ask, {
          born: st.birthtimeMs, mtime: st.mtimeMs, cutoff: o.cutoff, capped: o.removed.length >= o.cap,
        });
        if (why) {
          if (why === 'origin-unasked') o.onOriginUnasked?.(tree);
          if (o.saveToOrigin && why === 'fleet-checkout-dirty' && o.apply && o.mayGo(tree)) {
            if (deps.busyPaths().some(b => matchesBusyEntry(tree, b))) { keep('busy'); continue; }
            keep(saveMissionWork(tree, deps, o.ask, o.saveMaxBytes, o.originTimeoutMs));
          } else keep(why);
          continue;
        }
        const held = o.atHq(tree);
        if (!o.mayGo(tree)) continue;
        if (!held) { keep('hq-does-not-hold-it-yet'); continue; }
        let commit = '';
        if (o.apply) {
          if (deps.busyPaths().some(b => matchesBusyEntry(tree, b))) { keep('busy'); continue; }
          const current = lstatSync(tree);
          if (current.ino !== st.ino || current.mtimeMs !== st.mtimeMs || realpathSync(tree) !== tree) {
            keep('recent'); continue;
          }
          const head = deps.git(['rev-parse', '--verify', 'HEAD'], tree);
          commit = head.status === 0 ? head.stdout.trim() : '';
          const where = commit ? o.savedAt(tree, commit) : null;
          if (!commit || !where) { keep('origin-unasked'); o.onOriginUnasked?.(tree); continue; }
          const ledgerPath = o.stateRoot ? removedFoldersLedgerPath(o.stateRoot) : null;
          if (ledgerPath) {
            const recorded = recordFolderCommitBeforeRemove(ledgerPath, {
              folder: tree, commit, where, by: 'mission-worktree', at: deps.now().toISOString(),
            });
            if (!recorded.ok) { keep(recorded.why); continue; }
          }
          const headNow = deps.git(['rev-parse', '--verify', 'HEAD'], tree);
          if (headNow.status !== 0 || headNow.stdout.trim() !== commit) {
            if (ledgerPath) markFolderCommitOutcome(ledgerPath, { folder: tree, commit, ok: false, error: 'head-changed' });
            keep('head-changed');
            continue;
          }
          const removeFailed = lstatSync(join(tree, '.git')).isFile()
            ? (deps.git(['worktree', 'remove', tree], tree).status !== 0 || existsSync(tree))
            : !deps.removeDir(tree);
          if (ledgerPath) markFolderCommitOutcome(ledgerPath, { folder: tree, commit, ok: !removeFailed, ...(removeFailed ? { error: 'remove-failed' } : {}) });
          if (removeFailed) { keep('remove-failed'); continue; }
          o.removedCommits?.push({ folder: tree, commit });
        }
        o.removed.push(tree);
      } catch { keep('mission-reap-failed'); }
    }
  }
}
