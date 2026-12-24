import { execFileSync } from 'node:child_process';
import { opsNumber } from '../kit/ops-values/reader.js';
import { cuttableMain } from '../loops/rail-landing.js';

/** CUT-TAKES-THE-MEASURED-COMMIT: the release was cut from `origin/main` of that second, so customers got a commit nobody had measured. On
 *  12-24 main could not build its web screen for 21 minutes, and later not its desktop program.
 *  Observation: the commit, the tip of main and the commits between. Judgment: official green, web screen and desktop program build.
 *  Recovery: the next such commit starts the cut by itself; until then one card, never a cut of the tip. */
export type CutCommit = { sha: string; tip: string; behind: number } | { wait: string };

export function measuredCutCommit(root: string, repo: string, now: Date): CutCommit {
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 30_000 }).trim();
  const sha = cuttableMain(root, repo);
  if (!sha) return { wait: 'no commit of main is measured green with a web screen and a desktop program that build' };
  const tip = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}');
  const behind = Number(git('rev-list', '--count', '--first-parent', `${sha}..${tip}`));
  const age = Math.round((+now - Number(git('show', '-s', '--format=%ct', sha)) * 1000) / 60_000);
  const max = opsNumber('release-cadence.yaml#primary.cut_commit_max_age_minutes', root);
  if (behind > 0 && age > max) return { wait: `the newest measured commit ${sha.slice(0, 12)} is ${age} min old and ${behind} commits behind main (limit ${max} min)` };
  return { sha, tip, behind };
}
