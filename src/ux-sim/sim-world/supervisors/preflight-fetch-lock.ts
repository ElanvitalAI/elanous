// SIM-WORLD supervisors · PREFLIGHT-FETCH-LOCK.
// A pre-merge git fetch that fails on «cannot lock ref» is retried once. The land continues when the retry
// succeeds. A persistent lock is HOLD rc 75 (requeue), never a refusal. Two landers share one checkout.
import { readPrMetaViaGit, type CmdResult, type GitRunner } from '../../../land-guard/direct-land-git.js';
import { GOVERNOR_EXIT } from '../../../kit/gh-governor/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const HEAD = 'a'.repeat(40);
const LOCK = "error: cannot lock ref 'refs/remotes/origin/main': is at abc";
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

/** First `locks` fetches fail with «cannot lock ref»; later fetches succeed. Counts every fetch. */
function racingGit(locks: number): { git: GitRunner; fetches: () => number } {
  let n = 0;
  const git: GitRunner = (_repo, args): CmdResult => {
    const a = [...args];
    if (a[0] === 'ls-remote') return { ok: true, status: 0, stdout: `${HEAD}\trefs/pull/44755/head\n`, stderr: '' };
    if (a[0] === 'fetch') {
      n += 1;
      if (n <= locks) return { ok: false, status: 1, stdout: '', stderr: LOCK };
      return { ok: true, status: 0, stdout: '', stderr: '' };
    }
    if (a[0] === 'rev-parse') return { ok: true, status: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
    if (a[0] === 'merge-base') return { ok: true, status: 0, stdout: `${'c'.repeat(40)}\n`, stderr: '' };
    if (a[0] === 'diff') return { ok: true, status: 0, stdout: 'src/land-guard/direct-land-git.ts\n', stderr: '' };
    return { ok: false, status: 1, stdout: '', stderr: `unexpected ${a[0]}` };
  };
  return { git, fetches: () => n };
}

const read = (git: GitRunner) => readPrMetaViaGit({
  repo: '/tmp/preflight-fetch-lock', pr: 44755, expectedHead: HEAD, snapshotRow: null, git,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PREFLIGHT-FETCH-LOCK',
    title: 'pre-merge fetch «cannot lock ref»: one retry continues the land; a persistent lock is HOLD rc 75, never refused',
    async run(ctx) {
      const once = racingGit(1);
      const continued = read(once.git);
      if (!continued.ok) return fail('retry-continues', continued);
      if (once.fetches() !== 2) return fail('retry-count', once.fetches());
      if (continued.head !== HEAD) return fail('head', continued.head);

      const stuck = racingGit(3);
      const held = read(stuck.git);
      if (held.ok || !held.hold) return fail('persistent-hold', held);
      if (stuck.fetches() !== 2) return fail('persistent-retries', stuck.fetches());
      if (!/cannot lock ref/i.test(held.why)) return fail('why', held.why);
      // rc 75 is the requeue code (EX_TEMPFAIL). A refusal is rc 3 — this path must not use it.
      if (GOVERNOR_EXIT !== 75) return fail('rc75', GOVERNOR_EXIT);

      const other = racingGit(0);
      other.git('/tmp/preflight-fetch-lock', ['fetch', '-q', 'origin', 'main'], 1000);
      const peer = read(other.git);
      if (!peer.ok) return fail('peer-continues', peer);
      if (other.fetches() !== 2) return fail('two-landers', other.fetches());

      ctx.recorder.event('sup:preflight-fetch-lock', {
        continuedFetches: once.fetches(), hold: held.hold === true, rc: GOVERNOR_EXIT, peerFetches: other.fetches(),
      });
      return { ok: true };
    },
  },
];
