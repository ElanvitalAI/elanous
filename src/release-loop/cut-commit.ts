import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '../kit/homeostasis/ledger.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { appsBuild, cuttableMain, measuredGreen, newestGreenMain } from '../loops/rail-landing.js';

/** CUT-TAKES-THE-MEASURED-COMMIT: the release was cut from `origin/main` of that second, so customers got a commit nobody had measured. On
 *  12-24 main could not build its web screen for 21 minutes, and later not its desktop program.
 *  Observation: the commit, the tip of main and the commits between. Judgment: official green, web screen and desktop program build.
 *  Recovery: the next such commit starts the cut by itself; until then one card, never a cut of the tip. */
export interface LeftBehindLanding { sha: string; title: string }
export type CutCommit = {
  sha: string;
  tip: string;
  behind: number;
  newestGreen?: string;
  leftBehind?: LeftBehindLanding[];
  leftBehindError?: string;
  named?: { by: string; reason: string };
  passedOver?: string;
} | { wait: string };

/** CUT-TAKES-THE-NAMED-COMMIT: the app a person looked at is the app customers get. The owner names its commit; landings go on, and the cut takes that one. */
interface NamedCut { sha: string; by: string; reason: string; at: string }
const namedPath = (root: string, version: string) => join(root, 'release', version, 'cut-from.json');

const gitIn = (repo: string) => (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 30_000 }).trim();
const onMain = (git: ReturnType<typeof gitIn>, sha: string) => { try { git('merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'); return true; } catch { return false; } };

/** Why a named commit cannot be cut, or null: the same green measure and the same two builds as every cut. */
function unusable(root: string, repo: string, sha: string): string | null {
  if (!/^[a-f0-9]{40}$/.test(sha) || !onMain(gitIn(repo), sha)) return 'is not on main';
  if (!measuredGreen(root)(sha)) return 'was not measured green on main';
  return appsBuild(root, repo, sha) ? null : 'has a web screen or a desktop program that is not known to build';
}
export function nameCutCommit(root: string, repo: string, version: string, ref: string, by: string, reason: string, now: Date): NamedCut {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !by.trim() || !reason.trim()) throw new Error('a release version, --by and --reason are needed');
  const sha = gitIn(repo)('rev-parse', '--verify', `${ref}^{commit}`), why = unusable(root, repo, sha);
  if (why) throw new Error(`${sha.slice(0, 12)} ${why}`);
  const row: NamedCut = { sha, by, reason, at: now.toISOString() };
  writeJsonAtomic(namedPath(root, version), row);
  return row;
}
/** The named commit as it stands now. One that cannot be cut any more never stops a release: the cut goes on without it and says so. */
function namedNow(root: string, repo: string, version: string): { named?: NamedCut; passedOver?: string } {
  if (!existsSync(namedPath(root, version))) return {};
  try {
    const named = JSON.parse(readFileSync(namedPath(root, version), 'utf8')) as NamedCut, why = unusable(root, repo, named.sha);
    return why ? { passedOver: `the named commit ${named.sha.slice(0, 12)} ${why}` } : { named };
  } catch (e) { return { passedOver: `the named commit cannot be read (${String(e).slice(0, 120)})` }; }
}
export function clearCutCommit(root: string, version: string): void { rmSync(namedPath(root, version), { force: true }); }

export function formatLeftBehind(from: Extract<CutCommit, { sha: string }>): string {
  if (from.leftBehindError) return ` Left-behind landings before ${from.newestGreen?.slice(0, 12) ?? 'newest green'}: ${from.leftBehindError}.`;
  if (!from.leftBehind?.length) return '';
  const list = from.leftBehind.map(l => `${l.sha.slice(0, 12)} ${l.title}`).join('; ');
  return ` Leaves behind ${from.leftBehind.length} green landing(s) before ${from.newestGreen!.slice(0, 12)}: ${list}.`;
}

export function measuredCutCommit(root: string, repo: string, now: Date, version?: string): CutCommit {
  const git = gitIn(repo);
  const { named, passedOver } = version ? namedNow(root, repo, version) : {};
  const sha = named?.sha ?? cuttableMain(root, repo);
  if (!sha) return { wait: 'no commit of main is measured green with a web screen and a desktop program that build' };
  const tip = git('rev-parse', '--verify', 'refs/remotes/origin/main^{commit}');
  const behind = Number(git('rev-list', '--count', '--first-parent', `${sha}..${tip}`));
  const age = Math.round((+now - Number(git('show', '-s', '--format=%ct', sha)) * 1000) / 60_000);
  const max = opsNumber('release-cadence.yaml#primary.cut_commit_max_age_minutes', root);
  if (!named && behind > 0 && age > max) return { wait: `the newest measured commit ${sha.slice(0, 12)} is ${age} min old and ${behind} commits behind main (limit ${max} min)` };
  const newestGreen = newestGreenMain(root);
  let leftBehind: LeftBehindLanding[] | undefined;
  let leftBehindError: string | undefined;
  if (newestGreen && sha !== newestGreen) {
    try {
      let isAncestor = false;
      try {
        git('merge-base', '--is-ancestor', sha, newestGreen);
        isAncestor = true;
      } catch (err) {
        if ((err as { status?: number })?.status !== 1) throw err;
      }
      if (isAncestor) {
        const raw = git('log', '--first-parent', '--reverse', '--format=%H%x09%s', `${sha}..${newestGreen}`);
        leftBehind = raw.split('\n').filter(Boolean).map(line => {
          const [commit = '', ...title] = line.split('\t');
          return { sha: commit, title: title.join('\t') };
        });
      }
    } catch (e) {
      leftBehindError = `could not read landings between ${sha.slice(0, 12)} and ${newestGreen.slice(0, 12)}: ${String(e).slice(0, 120)}`;
    }
  }
  return {
    sha, tip, behind,
    ...(newestGreen ? { newestGreen } : {}),
    ...(leftBehind?.length ? { leftBehind } : {}),
    ...(leftBehindError ? { leftBehindError } : {}),
    ...(named ? { named: { by: named.by, reason: named.reason } } : {}),
    ...(passedOver ? { passedOver } : {}),
  };
}
