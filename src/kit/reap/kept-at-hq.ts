// KEPT-WORK-HQ-ANSWERS: finished work folders stay on a rented server while their commit is «not pushed», though HQ mostly has it (12-31: 674 of 775
// folders, 518 GB, on 17 servers). HQ asks for the commit ids, makes sure that it holds each one whole, gives it a name that no clean-up removes, and says
// which it holds. The server has no way into HQ and names nothing. It removes the folder at its next sweep, by the rules it has.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { policiesDir } from '../ops-values/reader.js';
import type { SshPort } from '../host-readiness/live.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { withoutGitRepositoryOverrides } from '../../self-implement/gate-remote.js';
import { hostPathAbsolute } from '../../worker/host-layout.js';
import type { Brought } from './bring-saved.js';
import { loadSpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';

/** A name under this is never removed by the clean-up of names (git-ref-hygiene). */
export const KEPT = 'refs/elanous/reaped/';
const ID = /^[0-9a-f]{40}$/u;
const GIT_MS = 60_000; // not-policy: one question to the local repository

/** `held` = HQ has the commit with everything in it, under its own name, read back; or it is part of HQ's own main, which needs no name. `missing` = HQ does not have it. `broken` = it has the commit and cannot
 *  prove the rest. `later` = the round was full. */
export interface HeldAtHq { held: string[]; missing: string[]; broken: string[]; later: number }

const gitAt = (dir: string, args: readonly string[]) => new Promise<{ ok: boolean; out: string }>(done => {
  execFile('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: GIT_MS, env: { ...withoutGitRepositoryOverrides(process.env), GIT_NO_LAZY_FETCH: '1' } },
    (error, stdout) => done({ ok: !error, out: stdout.trim() }));
});

export async function holdAtHq(o: { repo: string; /** the bare store that HQ's own pull of saved work fills */ store?: string; ids: readonly unknown[]; max: number }): Promise<HeldAtHq> {
  const r: HeldAtHq = { held: [], missing: [], broken: [], later: 0 };
  let names = 0;
  for (const id of new Set(o.ids.filter((x): x is string => typeof x === 'string' && ID.test(x)))) {
    // What HQ's own main holds takes no name and no place in the round: folders with unmerged work would wait behind it.
    if ((await gitAt(o.repo, ['merge-base', '--is-ancestor', id, 'refs/remotes/origin/main'])).ok) { r.held.push(id); continue; }
    if (names >= o.max) { r.later++; continue; }
    const there = async () => (await gitAt(o.repo, ['cat-file', '-e', `${id}^{commit}`])).ok;
    if (!await there() && o.store) {
      // The commit is asked for by its own id. Looking for a name that points at it read all 56,000 names for every commit: 3 to 12 seconds each at HQ (01-01).
      if ((await gitAt(o.store, ['cat-file', '-e', `${id}^{commit}`])).ok)
        await gitAt(o.repo, ['-c', 'protocol.version=2', '-c', 'fetch.prune=false', 'fetch', '--quiet', '--no-prune', '--no-tags', '--no-write-fetch-head', '--refmap=', o.store, id]);
    }
    if (!await there()) { r.missing.push(id); continue; }
    // Every commit, folder and file that main does not bring: git's own check after a fetch. Main itself is on GitHub.
    const whole = (await gitAt(o.repo, ['rev-list', '--objects', '--quiet', id, '--not', 'refs/remotes/origin/main'])).ok;
    if (whole) await gitAt(o.repo, ['update-ref', KEPT + id, id]);
    const named = whole && (await gitAt(o.repo, ['rev-parse', '--verify', '-q', `${KEPT}${id}^{commit}`])).out === id;
    if (named) names++;
    (named ? r.held : r.broken).push(id);
  }
  return r;
}

export interface KeptWorkTurn { at: string; asked?: number; held?: number; missing?: number; broken?: number; later?: number; /** fetched for this answer */ brought?: number; /** too large for a round, or of unknown size */ tooBig?: string[]; error?: string;
  /** copies of failed bodies that stay longer than a day, each with its reason (src/worker/failed-copy.ts) */ stays?: { folder: string; why: string }[] }
const json = (out: string): Record<string, unknown> | null => { try { return JSON.parse(out.trim().split('\n').pop() ?? '') as Record<string, unknown>; } catch { return null; } };

/** One round with one server: ask, hold, say. Anything unclear is an error in the record, and the folders stay. */
export async function keptWorkTurn(o: { host: string; ssh: SshPort; at: Date; ms: number; max: number; hold?: (ids: readonly unknown[], max: number) => Promise<HeldAtHq>;
  /** fetches just these commits from that server into HQ's store (bring-saved.ts), so that the answer does not wait for HQ's own pull */ bring?: (ids: readonly string[]) => Promise<Brought> }): Promise<KeptWorkTurn> {
  const at = o.at.toISOString(), ask = (words: string) => o.ssh(o.host, `bash -lc "eln capsule ws ${words} --json"`, o.ms).catch(() => ({ status: null, stdout: '' }));
  const first = await ask('unsaved'), list = json(first.stdout);
  if (first.status !== 0 || list?.schema !== 'unsaved-work/1' || !Array.isArray(list.commits)) return { at, error: first.status === null ? 'no answer in time' : `unreadable list, exit ${first.status}` };
  const stays = Array.isArray(list.stays) && list.stays.length ? { stays: list.stays as KeptWorkTurn['stays'] } : {};
  if (!list.commits.length) return { at, asked: 0, ...stays };
  const asked = list.commits.length;
  let r: HeldAtHq;
  let brought: Brought | undefined;
  try {
    const hold = o.hold ?? liveHold;
    r = await hold(list.commits, o.max);
    if (r.missing.length && o.bring) {
      brought = await o.bring(r.missing);
      if (brought.brought.length) {
        // «held» is said by the same check as before, after a second look at HQ.
        const again = await hold(brought.brought, o.max), missing = r.missing.filter(id => !brought!.brought.includes(id));
        r = { held: [...r.held, ...again.held], missing: [...missing, ...again.missing], broken: [...r.broken, ...again.broken], later: r.later + again.later };
      }
    }
  }
  catch (e) { const why = e instanceof Error ? e.message : String(e); return { at, asked, ...stays, error: `HQ could not look: ${why.slice(0, 200)}` }; }
  const turn = { at, asked, held: r.held.length, missing: r.missing.length, broken: r.broken.length, later: r.later, ...(brought?.brought.length ? { brought: brought.brought.length } : {}), ...(brought?.tooBig.length ? { tooBig: brought.tooBig } : {}), ...stays,
    ...(brought?.error ? { error: `the fetch of what HQ lacks: ${brought.error}` } : {}) };
  if (!r.held.length) return turn;
  const second = await ask(`held ${r.held.join(' ')}`);
  return second.status === 0 && json(second.stdout)?.held === r.held.length ? turn : { ...turn, error: 'the server did not confirm the answer' };
}

const liveHold = (ids: readonly unknown[], max: number): Promise<HeldAtHq> => holdAtHq({ ids, max, repo: join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS),
  store: hostPathAbsolute(loadSpotCheckpointPolicy(join(policiesDir(), 'spot-checkpoint.yaml')).hq.store) });
