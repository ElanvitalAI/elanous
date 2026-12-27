// Give synthetic repositories a real, local origin/main for the shipped capsule start path.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function addLocalOrigin(repo: string, root: string): void {
  const origin = join(root, 'origin.git');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', origin], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', origin], { stdio: 'pipe' });
  execFileSync('git', ['-C', repo, 'push', '-q', 'origin', 'main'], { stdio: 'pipe' });
}
