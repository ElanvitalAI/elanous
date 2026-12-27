// Partial evidence: a concurrent first refresh must not start a second fetch or claim freshness.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { refreshLocalGitLatest, type LocalGitRunner } from '../../../kit/gh-governor/open-pr-snapshot.js';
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
    return calls === 1 && nestedOk === false && outer.ok === false ? { ok: true } : simWorldFailure('concurrent refresh duplicated or reported success', JSON.stringify({ calls, nestedOk, outerOk: outer.ok }));
  },
}];
