/**
 * CONFLICT-REPAIR-SMALL-CHECKOUT — the folder of a merge holds only the files that are worked on.
 *
 * S: a repair opens a folder of the repository for every branch it brings onto main.
 * C (12-29, HQ): each folder was a whole checkout, 65,600 files and up to 15 CPU-seconds, and most repairs read none of them: git answers
 *    from its own store, and the ladder reads only the files in conflict. Eight of them ran in 100 seconds.
 * A: the folder starts with the index alone. Git itself writes a file here when it stops in conflict. Whoever needs the whole tree (a
 *    generator, a test, the model that reads around a conflict) calls `fill` first and has what a whole checkout has.
 *
 * It uses the settings of one worktree, which git keeps apart only with `extensions.worktreeConfig`. A repository without it gets the
 * whole checkout as before; its settings are not touched.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { debug } from '../../debug/log.js';
import type { GitRun } from '../../git-fs/smart-run.js';

export interface MergeFolder { git: GitRun; /** The whole tree is here afterwards. false = it could not be written: do not go on. */ fill: () => boolean }

/** A detached worktree of `head` at `wt`; null = git could not make it. */
export function openMergeFolder(repo: GitRun, mk: (cwd: string) => GitRun, wt: string, head: string): MergeFolder | null {
  const own = repo(['config', '--get', '--type=bool', 'extensions.worktreeConfig']).stdout.trim() === 'true';
  if (!own) return repo(['worktree', 'add', '-q', '--detach', wt, head]).status === 0 ? { git: mk(wt), fill: () => true } : null;
  if (repo(['worktree', 'add', '-q', '--no-checkout', '--detach', wt, head]).status !== 0) return null;
  const git = mk(wt);
  const at = git(['rev-parse', '--path-format=absolute', '--git-path', 'info/sparse-checkout']);
  const list = at.stdout.trim();
  if (at.status !== 0 || !list) return null;
  const files = (patterns: string) => { mkdirSync(dirname(list), { recursive: true }); writeFileSync(list, patterns); };
  files('/.gitattributes\n');
  for (const [key, value] of [['core.sparseCheckout', 'true'], ['core.sparseCheckoutCone', 'false'], ['index.sparse', 'false']] as const) {
    if (git(['config', '--worktree', key, value]).status !== 0) return null;
  }
  if (git(['read-tree', '-m', '-u', 'HEAD']).status !== 0) return null;
  let whole = false;
  return {
    // git refuses to stage a file outside the list unless it is told that this is meant
    git: (args, opts) => git((args[0] === 'add' || args[0] === 'rm') && args.includes('--') ? [args[0], '--sparse', ...args.slice(1)] : args, opts),
    fill: () => {
      if (whole) return true;
      files('/*\n');
      const r = git(['sparse-checkout', 'reapply']);
      whole = r.status === 0;
      debug.log('smart-merge', 'whole-tree', { wt, ok: whole, ...(whole ? {} : { why: r.stderr.trim().slice(0, 200) }) }, { level: whole ? 'info' : 'warn' });
      return whole;
    },
  };
}
