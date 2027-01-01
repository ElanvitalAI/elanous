// CUSTOMER-NAMES-LOST: a small repository with one commit whose file carries a made-up name, for the proofs of the public doors.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';

export const TRIAL_NAME = 'Fictional Zorpli';
export function trialCommit(root: string) {
  const repo = join(root, 'trial-repo'), listPath = join(root, 'trial-names.txt');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'page.ts'), `// made for ${TRIAL_NAME}\n`);
  const git = (...args: string[]) => {
    const r = spawnSync('git', ['-c', 'user.name=trial', '-c', 'user.email=trial@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`trial repository: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'trial');
  return { commit: git('rev-parse', 'HEAD'), from: { git: gitAt(repo), listPath }, list: (name: string) => writeFileSync(listPath, `${name}\n`) };
}
