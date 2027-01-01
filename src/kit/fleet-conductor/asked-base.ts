// ASKED-BASE-FETCHED-BY-NAME. S: a goal may name the commit it starts from. C: HQ's store leaves objects out, and asking whether the commit is there made git download
// whatever it lacked, a pack of tens of seconds in the middle of a refill (12-31); a download that failed ended the goal as «commit not found».
// Q: how does HQ learn whether a commit exists? A: it looks in its own store only, fetches exactly that commit once, and looks again.
// 세 얼굴: 관측 = event asked-base-wait with the words below / 판단 근거 = the remote's own answer / 수복과 인계 = only «nobody has it» ends the goal, everything else waits
import { spawnSync } from 'node:child_process';
import { noLazyFetchEnv } from '../../git-fs/no-lazy-fetch.js';

export type AskedCommit = { readonly ok: true; readonly commit: string } | { readonly ok: false; readonly detail: string; readonly missing?: true };

export function askedCommit(input: { readonly cwd: string; readonly remote: string; readonly commit: string; readonly timeoutMs: number }): AskedCommit {
  const { cwd, remote, commit, timeoutMs: timeout } = input;
  const here = (): boolean => spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd, timeout, env: noLazyFetchEnv() }).status === 0;
  if (here()) return { ok: true, commit };
  const got = spawnSync('git', ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', remote, `+${commit}:refs/fleet-asked/base/${commit}`],
    { cwd, encoding: 'utf8', timeout, env: { ...process.env, LC_ALL: 'C' } });
  if (got.status === 0 && here()) return { ok: true, commit };
  const said = String(got.stderr || got.error || `exit ${got.status}`).trim().split('\n').at(-1)!.slice(0, 200);
  if (got.status === 0 || /not our ref|couldn't find remote ref/iu.test(String(got.stderr))) return { ok: false, detail: `commit not found, here or on ${remote}`, missing: true };
  return { ok: false, detail: `the commit is not at HQ yet and could not be fetched: ${said}` };
}
