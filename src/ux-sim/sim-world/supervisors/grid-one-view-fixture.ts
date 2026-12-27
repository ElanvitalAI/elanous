import { spawnSync } from 'node:child_process';

/** Make a disposable checkout so mutation checks never touch a shared worktree. */
export function cloneForGridEvidence(root: string, destination: string): void {
  const result = spawnSync('git', ['clone', '--quiet', '--shared', root, destination], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Could not clone grid evidence fixture: ${result.stderr}`);
}
