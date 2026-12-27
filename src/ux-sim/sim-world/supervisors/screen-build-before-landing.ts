// SCREEN-BUILD-BEFORE-LANDING — a missing manifest must not skip a changed page.
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { screenBeforeLand } from '../../../land-graph/train/screen-before-land.js';
import { join } from 'node:path';
import { runPwaBuildGate } from '../../../../scripts/ci-pwa-build-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCREEN-BUILD-BEFORE-LANDING',
  title: 'A deleted screen manifest cannot bypass the build gate',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'missing-manifest');
    mkdirSync(root, { recursive: true });
    const output: string[] = [];
    let builds = 0;
    const rc = runPwaBuildGate({ cwd: root, args: ['--changed-files', 'apps/pwa/src/app/page.tsx'],
      log: s => output.push(s), error: s => output.push(s),
      runBuild: () => { builds++; return { status: 1, output: 'Type error: invalid page export' }; },
    });
    if (builds !== 1 || rc !== 1) return simWorldFailure('changed page bypassed build', `builds=${builds} rc=${rc}`);
    if (!output.join('\n').includes('Type error: invalid page export')) return simWorldFailure('build error missing', output.join('\n'));
    const repo = join(ctx.universeRoot, 'screen-merge');
    mkdirSync(join(repo, 'apps/pwa'), { recursive: true });
    const git = (...args: string[]) => { const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'apps/pwa/page.tsx'), 'base'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'apps/pwa/page.tsx'), 'broken page'); git('commit', '-qam', 'page'); const head = git('rev-parse', 'HEAD');
    git('checkout', '-q', base); writeFileSync(join(repo, 'main-file'), 'main'); git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD');
    const state = join(ctx.universeRoot, 'state');
    let answer: (r: { rc: number; out: string } | undefined) => void = () => {}, builtTree = '';
    const look = (pr: number, at: string, sha: string) => screenBeforeLand(state, repo, at, { pr, head: sha }, async commit => {
      builtTree = `${git('show', `${commit}:apps/pwa/page.tsx`)}/${git('show', `${commit}:main-file`)}`;
      return new Promise(done => { answer = done; });
    });
    const end = async (r: { rc: number; out: string } | undefined) => { answer(r); await Bun.sleep(0); await Bun.sleep(0); };
    const first = look(1, main, head);
    if (first.go || !('wait' in first) || builtTree !== 'broken page/main') return simWorldFailure('the merged tree was not built beside the landing', `${JSON.stringify(first)} ${builtTree}`);
    await end({ rc: 1, out: 'Type error: invalid page export' });
    const red = look(1, main, head);
    if (red.go || !('red' in red) || !red.red.includes('Type error: invalid page export')) return simWorldFailure('merged screen failure not blocked', JSON.stringify(red));
    look(2, main, head); await end(undefined);
    const lost = look(2, main, head);
    if (!lost.go || !lost.note) return simWorldFailure('a build no server measured held the PR', JSON.stringify(lost));
    // The second of two screen PRs is built again after the first landed.
    look(3, main, head); await end({ rc: 0, out: '' });
    if (!look(3, main, head).go) return simWorldFailure('a green build did not let the PR go');
    writeFileSync(join(repo, 'apps/pwa/second.tsx'), 'other page'); git('add', '.'); git('commit', '-qm', 'other screen PR');
    const again = look(3, git('rev-parse', 'HEAD'), head);
    if (again.go || !('wait' in again)) return simWorldFailure('an old build stood for a new screen', JSON.stringify(again));
    await end({ rc: 0, out: '' });
    const unrelated = look(4, base, main);
    if (!unrelated.go || unrelated.note) return simWorldFailure('unrelated change waited for build', JSON.stringify(unrelated));
    ctx.recorder.event('screen-gate', { builds, rc });
    return { ok: true };
  },
}];
