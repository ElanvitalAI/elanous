// SUBAGENT-CAPSULE-L2-DEPS: a writable capsule folder gets its dependencies before the body starts.
// Observation: capsule.workspace dependencies-ready. Decision: reuse needs an identical lockfile (git-fs/worktree.ts owns the rule).
// Recovery: a failed install throws WORKTREE_DEPENDENCIES_UNAVAILABLE, which ends the capsule as blocked before any model call.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { linkWorktreeDependencies, prepareWorktreeDependencies } from '../git-fs/worktree.js';

/** Links the host's sealed dependency store. A lockfile the store has not seen is installed once here and then stored for later folders. */
export function attachCapsuleDependencies(repo: string, worktree: string): 'linked' | 'installed' | 'none' {
  const started = Date.now();
  // The pre-push type check also reads apps/pwa whenever a changed export can reach it, so both trees are prepared for every goal.
  const trees = ['.', 'apps/pwa'].filter(tree => existsSync(join(worktree, tree, 'package.json')));
  const ready = () => trees.every(tree => existsSync(join(worktree, tree, 'node_modules')));
  linkWorktreeDependencies(repo, worktree);
  // The repository checkout may sit on another lockfile; the store is keyed by the lockfile this folder carries.
  if (!ready()) linkWorktreeDependencies(worktree, worktree);
  const linked = ready();
  // Compared against this folder, not the repository checkout, whose other lockfile would detach the link just made.
  prepareWorktreeDependencies(worktree, worktree, { skipPwaDependencies: false }, {});
  const how = linked ? 'linked' : ready() ? 'installed' : 'none';
  if (how === 'installed') linkWorktreeDependencies(worktree, worktree);
  debug.log('capsule.workspace', 'dependencies-ready', { worktree, how, ms: Date.now() - started });
  return how;
}
