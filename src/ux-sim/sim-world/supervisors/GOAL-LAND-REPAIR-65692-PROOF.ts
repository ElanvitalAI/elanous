import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { screenBeforeLand } from '../../../land-graph/train/screen-before-land.js';
import type { SimWorldScenario } from '../types.js';

function git(repo: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || `git ${args.join(' ')} failed`);
  return r.stdout.trim();
}

function commit(repo: string, file: string, text: string, msg: string): string {
  const target = join(repo, file);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, text);
  git(repo, 'add', file);
  git(repo, 'commit', '-qm', msg);
  return git(repo, 'rev-parse', 'HEAD');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65692-PROOF',
  title: 'Merged-tree screen build gate stays fail-closed on unmeasured/failed builds and re-checks when main moves',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'goal-65692-proof-'));
    try {
      const repo = join(root, 'repo');
      const state = join(root, 'state');
      mkdirSync(repo, { recursive: true });
      mkdirSync(state, { recursive: true });
      git(repo, 'init', '-qb', 'main');
      git(repo, 'config', 'user.name', 'sim');
      git(repo, 'config', 'user.email', 'sim@example.invalid');

      const base = commit(repo, 'README.md', 'base\n', 'base');
      const screenHead = commit(repo, 'apps/pwa/page.tsx', 'export const page = 1;\n', 'screen change');
      git(repo, 'checkout', '-q', base);
      const docsHead = commit(repo, 'docs/note.md', 'note\n', 'docs change');

      const settle = async () => {
        // wait-reason: allow the async screen build promise and atomic ledger write to settle on the next event-loop turns.
        await Bun.sleep(0);
        // wait-reason: second turn ensures the .then() handler after .catch() has written screen-builds.json.
        await Bun.sleep(0);
      };

      const unmeasuredFirst = screenBeforeLand(state, repo, base, { pr: 65692, head: screenHead }, async () => Promise.reject(new Error('build host unreachable')));
      assert.equal(unmeasuredFirst.go, false);
      assert.ok('wait' in unmeasuredFirst);
      await settle();
      const unmeasuredFinal = screenBeforeLand(state, repo, base, { pr: 65692, head: screenHead }, async () => ({ rc: 0, out: '' }));
      assert.deepEqual(unmeasuredFinal, { go: false, red: 'Merged screen build was not measured' });

      const greenFirst = screenBeforeLand(state, repo, base, { pr: 65693, head: screenHead }, async () => ({ rc: 0, out: '' }));
      assert.equal(greenFirst.go, false);
      await settle();
      const greenFinal = screenBeforeLand(state, repo, base, { pr: 65693, head: screenHead }, async () => ({ rc: 1, out: 'should not rebuild' }));
      assert.deepEqual(greenFinal, { go: true });

      const movedMain = screenBeforeLand(state, repo, docsHead, { pr: 65693, head: screenHead }, async () => ({ rc: 0, out: '' }));
      assert.equal(movedMain.go, false);
      assert.ok('wait' in movedMain);
      await settle();
      const movedGreen = screenBeforeLand(state, repo, docsHead, { pr: 65693, head: screenHead }, async () => ({ rc: 0, out: '' }));
      assert.deepEqual(movedGreen, { go: true });

      let nonScreenBuilds = 0;
      const nonScreen = screenBeforeLand(state, repo, base, { pr: 65694, head: docsHead }, async () => {
        nonScreenBuilds++;
        return { rc: 0, out: '' };
      });
      assert.deepEqual(nonScreen, { go: true });
      assert.equal(nonScreenBuilds, 0);

      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
