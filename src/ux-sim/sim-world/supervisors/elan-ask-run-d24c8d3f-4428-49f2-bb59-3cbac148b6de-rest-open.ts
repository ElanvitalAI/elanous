// ELAN-ASK-RUN-D24C8D3F-4428-49F2-BB59-3CBAC148B6DE-REST-OPEN — Screen changes require a successful merged-tree web build.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { screenBeforeLand } from '../../../land-graph/train/screen-before-land.js';
import { webBuildPath } from '../../../land-graph/train/main-web-build.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function git(repo: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw Error(result.stderr || `git ${args.join(' ')} failed`);
  return result.stdout.trim();
}

function commit(repo: string, file: string, text: string, message: string): string {
  const target = join(repo, file);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
  git(repo, 'add', file);
  git(repo, 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-D24C8D3F-4428-49F2-BB59-3CBAC148B6DE-REST-OPEN',
  title: 'Screen changes require a successful merged-tree web build',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'screen-build-rest-open-'));
    try {
      const repo = join(root, 'repo'), state = join(root, 'state');
      mkdirSync(repo, { recursive: true });
      mkdirSync(state, { recursive: true });
      git(repo, 'init', '-qb', 'main');
      git(repo, 'config', 'user.name', 'sim');
      git(repo, 'config', 'user.email', 'sim@example.invalid');
      const base = commit(repo, 'main-file', 'base\n', 'base');
      const rejected = commit(repo, 'apps/pwa/page.tsx', 'broken\n', 'rejected screen build');
      git(repo, 'checkout', '-q', base);
      const successful = commit(repo, 'apps/pwa/other.tsx', 'working\n', 'successful screen build');
      git(repo, 'checkout', '-q', base);
      const docsOnly = commit(repo, 'docs/readme.md', 'docs\n', 'documentation only');

      const settleBuild = async () => {
        // wait-reason: let the real screen gate's asynchronous build result update its ledger row before the second look.
        await Bun.sleep(0);
        // wait-reason: the build callback and the atomic ledger write use separate event-loop turns.
        await Bun.sleep(0);
      };
      const rejectedFirst = screenBeforeLand(state, repo, base, { pr: 1, head: rejected }, async () => Promise.reject(new Error('build server unavailable')));
      await settleBuild();
      const rejectedFinal = screenBeforeLand(state, repo, base, { pr: 1, head: rejected }, async () => ({ rc: 0, out: '' }));

      if (!(rejectedFirst.go === false && 'wait' in rejectedFirst))
        return simWorldFailure('C1 did not wait for the merged-tree build', JSON.stringify(rejectedFirst));
      if (!(rejectedFinal.go === false && 'red' in rejectedFinal && rejectedFinal.red === 'Merged screen build was not measured'))
        return simWorldFailure('C1 let an unmeasured screen build land', JSON.stringify(rejectedFinal));

      screenBeforeLand(state, repo, base, { pr: 4, head: rejected }, async () => ({ rc: 1, out: 'invalid screen' }));
      await settleBuild();
      writeJsonAtomic(webBuildPath(state), { commit: base, at: new Date().toISOString(), ok: false, broken: { from: base } });
      const brokenMain = screenBeforeLand(state, repo, base, { pr: 4, head: rejected }, async () => ({ rc: 0, out: '' }));
      if (brokenMain.go !== false || !('red' in brokenMain) || brokenMain.red !== 'Merged screen build failed:\ninvalid screen')
        return simWorldFailure('C1 let a failed merged build pass because main was broken', JSON.stringify(brokenMain));

      const successfulFirst = screenBeforeLand(state, repo, base, { pr: 2, head: successful }, async () => ({ rc: 0, out: '' }));
      await settleBuild();
      const successfulFinal = screenBeforeLand(state, repo, base, { pr: 2, head: successful }, async () => ({ rc: 0, out: '' }));
      if (successfulFirst.go !== false || successfulFinal.go !== true)
        return simWorldFailure('C1 did not allow a successful merged-tree build', JSON.stringify({ successfulFirst, successfulFinal }));

      let newerTreeBuilt = false;
      const newerBase = screenBeforeLand(state, repo, docsOnly, { pr: 2, head: successful }, async merged => {
        newerTreeBuilt = git(repo, 'show', `${merged}:docs/readme.md`) === 'docs'
          && git(repo, 'show', `${merged}:apps/pwa/other.tsx`) === 'working';
        return { rc: 0, out: '' };
      });
      if (newerBase.go !== false || !('wait' in newerBase) || !newerTreeBuilt)
        return simWorldFailure('C1 reused a build for a different merged tree', JSON.stringify({ newerBase, newerTreeBuilt }));
      await settleBuild();
      const newerGreen = screenBeforeLand(state, repo, docsOnly, { pr: 2, head: successful }, async () => ({ rc: 1, out: 'unexpected' }));
      if (newerGreen.go !== true)
        return simWorldFailure('C1 did not accept the successful build of the newer merged tree', JSON.stringify(newerGreen));

      let builds = 0;
      const noScreen = screenBeforeLand(state, repo, base, { pr: 3, head: docsOnly }, async () => {
        builds++;
        return { rc: 0, out: '' };
      });
      if (!(noScreen.go === true && builds === 0))
        return simWorldFailure('C2 waited for a web build without a screen change', JSON.stringify({ noScreen, builds }));

      const unread = screenBeforeLand(state, repo, 'missing-main', { pr: 5, head: rejected }, async () => ({ rc: 0, out: '' }));
      if (unread.go !== false || !('red' in unread) || unread.red !== 'Changed screen files could not be read')
        return simWorldFailure('unread screen changes did not stop landing', JSON.stringify(unread));

      let finishOld!: (result: { rc: number; out: string }) => void;
      const old = screenBeforeLand(state, repo, base, { pr: 6, head: rejected }, () => new Promise(resolve => { finishOld = resolve; }));
      const newer = screenBeforeLand(state, repo, base, { pr: 6, head: successful }, async () => ({ rc: 1, out: 'newer failed' }));
      await settleBuild();
      finishOld({ rc: 0, out: '' });
      await settleBuild();
      const latest = screenBeforeLand(state, repo, base, { pr: 6, head: successful }, async () => ({ rc: 0, out: '' }));
      if (old.go !== false || newer.go !== false || latest.go !== false || !('red' in latest) || latest.red !== 'Merged screen build failed:\nnewer failed')
        return simWorldFailure('stale build result overwrote the newer head', JSON.stringify({ old, newer, latest }));

      // C3 is not established by these gate-level checks: the original train scene must be run independently.
      ctx.recorder.event('done-when', {
        C1: 'unmeasured screen build is red; successful merged-tree build is green',
        C2: 'non-screen change is green without invoking the build',
        C3: 'not measured by this scene',
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
