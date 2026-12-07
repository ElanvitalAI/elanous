import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mirrorHome, mirrorStatePath, mirrorTick, mirrorTickPath, realGit, type MirrorDeps, type MirrorState } from '../../../kit/gh-proxy/mirror.js';
import { liveGhProxyPolicy } from '../../../kit/gh-proxy/policy.js';

import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-WATCHERS-RETIRE-TO-EVENTS-MIRROR',
  title: 'The mirror records PR ref changes from its existing fetch',
  async run(ctx) {
    const root = ctx.universeRoot;
    const source = join(root, 'source');
    const mirror = join(root, 'mirror.git');
    const stateRoot = join(root, 'state');
    function git(...args: string[]): string {
      const result = realGit(args);
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    }

    git('init', '-q', '--initial-branch=main', source);
    const commit = (message: string) => {
      git('-C', source, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', message, '--allow-empty');
      return git('-C', source, 'rev-parse', 'HEAD');
    };
    const before = commit('first');
    git('-C', source, 'update-ref', 'refs/pull/12/head', before);
    git('-C', source, 'update-ref', 'refs/pull/13/head', before);
    const policy = liveGhProxyPolicy()!;
    let now = 1_000_000;
    const deps: MirrorDeps = { stateRoot, policy, git: realGit, now: () => now, sleep: ms => { now += ms; } };
    git('init', '-q', '--bare', mirror);
    git('--git-dir', mirror, 'fetch', '-q', source, ...policy.mirror.refspecs);
    mkdirSync(mirrorHome(stateRoot), { recursive: true });
    const state: MirrorState = {
      schema: 1, mirror, upstream: source, consumers: [], lastOkAt: now, lastTryAt: now,
      lastError: '', fallback: false, refreshes: 0, failures: 0,
    };
    writeFileSync(mirrorStatePath(stateRoot), JSON.stringify(state));

    const after = commit('second');
    git('-C', source, 'update-ref', 'refs/pull/12/head', after);
    git('-C', source, 'update-ref', 'refs/pull/14/head', after);
    git('-C', source, 'update-ref', '-d', 'refs/pull/13/head');
    now += policy.mirror.refreshMinIntervalSec * 1000;
    const observedAt = now;
    ctx.recorder.event('gh-mirror.injected-ref-changes', { updated: 12, removed: 13, added: 14 });
    strictEqual(mirrorTick(deps).outcome, 'ok');
    const receipt = JSON.parse(readFileSync(mirrorTickPath(stateRoot), 'utf8')) as ReturnType<typeof mirrorTick>;
    const events = receipt.refreshes.flatMap(row => row.prEvents ?? []).sort((a, b) => a.pr - b.pr);
    ctx.recorder.event('gh-mirror.pr-ref-changes', { events });
    deepStrictEqual(events, [
      { at: observedAt, pr: 12, before, after },
      { at: observedAt, pr: 13, before, after: null },
      { at: observedAt, pr: 14, before: null, after },
    ]);

    now += policy.mirror.refreshMinIntervalSec * 1000;
    deepStrictEqual(mirrorTick(deps).refreshes.flatMap(row => row.prEvents ?? []), []);
    return { ok: true };
  },
}];
