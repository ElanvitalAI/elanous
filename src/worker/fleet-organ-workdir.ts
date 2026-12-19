import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { FleetCleanup } from './fleet.js';
import { installCapsulePush } from './capsule-pre-push.js';
import { realChildHarnessHost } from './fleet-child-harness.js';
import {
  elanWorkdirBody, elanWorkdirRefusalLine, loadElanWorkdirPolicy, materializeElanWorkdir, validateElanWorkdirContract,
  type ElanWorkdirContract,
} from './workdir-contract.js';

export interface FleetOrganWorkdir {
  readonly contract: ElanWorkdirContract;
  readonly cwd: string;
  cleanup(): FleetCleanup;
}

function physicalPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : join(physicalPath(dirname(path)), basename(path));
}



function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/** Consume the parent's run contract, or use a body checkout the caller already owns. */
export function fleetOrganWorkdir(value: unknown, bodyId: string): FleetOrganWorkdir | undefined {
  if (value === undefined) return undefined;
  const policy = loadElanWorkdirPolicy();
  const run = value as ElanWorkdirContract;
  const input = validateElanWorkdirContract(value, {
    scope: run?.body?.worktree ? 'body' : run?.body ? 'plain' : run?.repo ? 'run' : 'mission', policy,
  });
  // A no-repo run gets its own scratch directory before plain-scope validation.
  if (!input.ok && input.reasons.some(({ code }) => code !== 'no-body' || !!run.body)) {
    throw new Error(elanWorkdirRefusalLine(input));
  }
  const contract = run.body ? run : elanWorkdirBody(run, bodyId);
  const worktree = contract.body?.worktree;
  const allocated = !run.body && !!worktree;
  const verdict = validateElanWorkdirContract(contract, {
    scope: worktree ? 'body' : 'plain', policy, ...(allocated ? { exists: existsSync } : {}),
  });
  if (!verdict.ok) throw new Error(elanWorkdirRefusalLine(verdict));
  const repo = contract.repo;
  const cleanup = (): FleetCleanup => {
    if (!allocated || !repo || !worktree || !existsSync(worktree)) return { salvaged: [], removed: [], left: [] };
    try {
      // Preserve local edits, commits, and ignored-file changes for the owner.
      // `git worktree remove` deletes ignored files; HEAD equality does not see them.
      const head = realChildHarnessHost.git(worktree, ['rev-parse', 'HEAD']).trim();
      if (head !== baseSha) throw new Error('worktree contains commits');
      const ignored = realChildHarnessHost.git(worktree, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']);
      if (ignored.length > 0) throw new Error('worktree contains ignored files');
      realChildHarnessHost.git(repo, ['worktree', 'remove', worktree]);
      return { salvaged: [], removed: [worktree], left: [] };
    } catch (error) {
      return { salvaged: [], removed: [], left: [{ path: worktree, reason: String(error) }] };
    }
  };
  let baseSha: string | undefined;
  if (worktree && repo && contract.worktreeRoot) {
    const root = contract.worktreeRoot;
    const anchor = physicalPath(root);
    if (!inside(anchor, realpathSync(repo)) || (!allocated && !inside(realpathSync(worktree), anchor))) {
      throw new Error('workdir contract refused: worktree-outside-root');
    }
    if (allocated) {
      baseSha = realChildHarnessHost.git(repo, ['rev-parse', '--verify', '--end-of-options', `${contract.base.sha ?? contract.base.ref}^{commit}`]).trim();
      realChildHarnessHost.git(repo, ['worktree', 'add', '--detach', '-q', worktree, baseSha]);
    }
  }
  try {
    if (allocated && worktree) installCapsulePush(worktree);
    materializeElanWorkdir(contract);
  }
  catch (error) { cleanup(); throw error; }
  return { contract, cwd: worktree ?? contract.body!.scratchDir, cleanup };
}
