// SPOT-STARTS-FROM-TODAYS-MAIN. S: a spot has no GitHub login. Its `origin` is a copy on its own disk, seeded from the bucket when the spot was
// made. C: only an install moved the main of that copy, so on 12-24 02:07 two repairs of main were sent to five spots, six times, and each said
// «origin/main does not have the reported commit». Q: which main does a body on a spot start from? A: HQ's main of now. The new commits go into
// the copy in front of the start. They are small (one hour of main: 0.4 MB); more than `ship.repair_seed_max_bytes` is the bucket's work.
// Observation: `spot-main-moved` and `spot-main-behind`. Decision: git's own answer from both sides, forward only. Recovery: the next start asks
// again, and a repair of main does not start where its own report is missing.
import { spawnSync } from 'node:child_process';
import { gitIn } from './light-repair.js';
import type { FleetConductorPolicy } from './index.js';

export interface FreshMain {
  /** The main that a body on this host starts from */ readonly main: string;
  readonly moved?: { readonly from: string; readonly bytes: number };
  /** Why the copy stayed behind HQ */ readonly why?: string;
  /** A commit the goals report, on HQ's main and not on this host */ readonly lacks?: string;
}

/** Spots that may refuse one repair of main before it goes to a server that reads main itself. 출처: DIRECTOR 12-24 02:5x */
export const MAIN_TRIES = 2;
/** After `waitMin` (`ship.repair_main_wait_min`), or when a new build went out, the spots are asked again: their main may have moved. */
export interface MainMissing { readonly n: number; readonly at: string; readonly build?: string }
const holds = (was: MainMissing | undefined, now: Date, waitMin: number, build: string | undefined): was is MainMissing => !!was && +now - Date.parse(was.at) < waitMin * 60_000 && was.build === build;
export const spotsLackMain = (was: MainMissing | undefined, now: Date, waitMin: number, build?: string): boolean => holds(was, now, waitMin, build) && was.n >= MAIN_TRIES;
export const missedAgain = (was: MainMissing | undefined, now: Date, waitMin: number, build?: string): MainMissing => ({ n: holds(was, now, waitMin, build) ? was.n + 1 : 1, at: now.toISOString(), ...(build ? { build } : {}) });
/** The main of a host that did not answer: no commit, so nothing may start from it. */ export const UNREAD = 'unread';
const SHA = /^[a-f0-9]{40}$/;
/** A goal that repairs main itself: FU-MAIN (a red test) and MAIN-TYPES (a type error). */
export const repairsMain = (id: string): boolean => /^(?:FU-MAIN|MAIN-TYPES)-/.test(id);
/** The commits at which a goal's own failure report was taken. */
export const reportedHeads = (text: string): string[] => [...new Set([...text.matchAll(/"head":"([a-f0-9]{40})"/g)].map(m => m[1]!))];

/** null = this host asks the real remote itself. A host that does not answer says so, and the start goes on as before. `to`: the main to send, when the
 *  caller has fixed one; else the one this checkout read last. */
export function liveFreshMain(host: string, heads: readonly string[], policy: FleetConductorPolicy, cwd: string, to?: string): FreshMain | null {
  if (!/^[A-Za-z0-9._-]+$/.test(host)) return null;
  const git = gitIn(policy, cwd), now = git('rev-parse', '--verify', to ? `${to}^{commit}` : `refs/remotes/${policy.ship.remote}/${policy.ship.base}`);
  // The copy's folder and its main in one connection. A URL that is no folder is a real remote.
  const ask = `cd ${policy.placement.remoteRepo} && copy=$(git ls-remote --get-url origin) && copy=\${copy#file://} && [ -d "$copy/objects" ] && echo "$copy" && git --git-dir="$copy" rev-parse refs/heads/${policy.ship.base}`;
  const said = spawnSync('sh', ['-c', `${policy.ship.gitSsh} "$0" "$1"`, host, ask], { encoding: 'utf8', timeout: policy.ship.timeoutSec * 1000 });
  const [copy = '', from = ''] = String(said.stdout ?? '').trim().split('\n').slice(-2);
  if (said.status === null || said.status === 255 || !now.ok) return { main: UNREAD, why: `its main was not read: ${now.ok ? String(said.stderr || said.error || 'no answer').trim().split('\n').at(-1)!.slice(0, 200) : now.why}` };
  if (said.status !== 0 || !copy.startsWith('/') || !SHA.test(from)) return null;
  const end = (main: string, rest: Partial<FreshMain>): FreshMain => {
    const lacks = heads.find(h => git('merge-base', '--is-ancestor', h, now.out).ok && !git('merge-base', '--is-ancestor', h, main).ok);
    return { main, ...rest, ...(lacks ? { lacks } : {}) };
  };
  if (from === now.out) return end(from, {});
  if (!git('merge-base', '--is-ancestor', from, now.out).ok) return end(from, { why: `its main ${from.slice(0, 12)} is not on the main of HQ` });
  const size = git('rev-list', '--objects', '--disk-usage', now.out, `^${from}`), bytes = Number(size.out);
  if (!size.ok || !(bytes <= policy.ship.repairSeedMaxBytes)) return end(from, { why: `the new commits are ${size.ok ? `${bytes} bytes` : 'unread'}, over ${policy.ship.repairSeedMaxBytes}` });
  const push = () => git('push', '-q', `${host}:${copy}`, `${now.out}:refs/heads/${policy.ship.base}`);
  // Two starts on one host: the other one moved it in between, and the second try finds nothing left to do.
  let sent = push(); if (!sent.ok) sent = push();
  return sent.ok ? end(now.out, { moved: { from, bytes } }) : end(from, { why: sent.why });
}
