// Partial evidence: a concurrent first refresh must not start a second fetch or claim freshness.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { assessLocalGitLatest, refreshLocalGitLatest, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-SHORT-PROCESSES-FEWER', title: 'Concurrent first refresh does not duplicate fetch',
  async run(ctx) {
    const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
    const deps = { stateRoot: join(ctx.universeRoot, 'state'), repo: join(ctx.universeRoot, 'repo'), policy, prNumbers: [], now: () => Date.now(), alive: () => true };
    let calls = 0, nestedOk: boolean | undefined;
    const git: LocalGitRunner = () => {
      calls++;
      if (calls === 1) nestedOk = refreshLocalGitLatest({ slug: 'sim/repo' }, { ...deps, git }).ok;
      return { status: 1, stdout: '', stderr: 'network failed' };
    };
    const outer = refreshLocalGitLatest({ slug: 'sim/repo' }, { ...deps, git });
    ctx.recorder.event('concurrent-first-refresh', { calls, nestedOk, outerOk: outer.ok });
    if (!(calls === 1 && nestedOk === false && outer.ok === false)) return simWorldFailure('concurrent refresh duplicated or reported success', JSON.stringify({ calls, nestedOk, outerOk: outer.ok }));

    const failedRead = assessLocalGitLatest(deps.stateRoot, { slug: 'sim/repo' }, policy, Date.now());
    ctx.recorder.event('read-after-failed-fetch', { ok: failedRead.ok, status: failedRead.ok ? 'fresh' : failedRead.status });
    if (failedRead.ok || failedRead.status !== 'failed') return simWorldFailure('expected failed read after fetch failure', JSON.stringify({ expected: 'failed', observed: failedRead.ok ? 'fresh' : failedRead.status }));

    let now = 1_700_000_000_000;
    let fetches = 0;
    const successGit: LocalGitRunner = (_repo, args) => {
      if (args[0] === 'fetch') fetches++;
      return { status: 0, stdout: args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '', stderr: '' };
    };
    const successDeps = { ...deps, stateRoot: join(ctx.universeRoot, 'fresh-state'), now: () => now, git: successGit };
    const first = refreshLocalGitLatest({ slug: 'sim/repo' }, successDeps);
    now += 30_000;
    const second = refreshLocalGitLatest({ slug: 'sim/repo' }, successDeps);
    now += 29_000;
    const third = refreshLocalGitLatest({ slug: 'sim/repo' }, successDeps);
    const observed = { fetches, firstOk: first.ok, second: second.ok ? (second.skipped ?? 'not skipped') : 'failed', third: third.ok ? (third.skipped ?? 'not skipped') : 'failed' };
    ctx.recorder.event('sequential-fresh-window', observed);
    if (!first.ok || !second.ok || second.skipped !== 'fresh' || !third.ok || third.skipped !== 'fresh' || fetches !== 1) {
      return simWorldFailure('expected one fetch and two fresh skips within a minute', JSON.stringify({ expected: { fetches: 1, firstOk: true, second: 'fresh', third: 'fresh' }, observed }));
    }
    return calls === 1 && nestedOk === false && outer.ok === false ? { ok: true } : simWorldFailure('concurrent refresh duplicated or reported success', JSON.stringify({ calls, nestedOk, outerOk: outer.ok }));
  },
}];
