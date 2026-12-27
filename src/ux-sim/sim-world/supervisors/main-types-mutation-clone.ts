import { execFileSync } from 'node:child_process';

/** Create an isolated checkout for destructive mutation tests without touching the caller. */
export function cloneForMutation(repo: string, destination: string): void {
  execFileSync('git', ['clone', '--shared', '--quiet', repo, destination], { stdio: 'pipe' });
}
