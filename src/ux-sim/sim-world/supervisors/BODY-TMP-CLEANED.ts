import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { loadTestFolderPolicy, runTestFolders } from '../../../kit/reap/test-folders.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-TMP-CLEANED', title: 'Ended body test folders go while live runs and results stay',
  async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'instance'), runs = join(root, 'elans/runs');
      const ended = join(runs, 'ended-run/bodies/one'), live = join(runs, 'live-run/bodies/two');
      const sim = 'tmp/simkit/simkit-20261223010203-77';
      const old = new Date('2020-01-01T00:00:00Z'), now = Date.parse('2026-12-24T00:00:00Z');
      const put = (body: string, path: string, content: string) => {
        const file = join(body, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, content);
      };
      put(ended, `${sim}/simkit-receipt.json`, '{"result":"saved"}');
      put(ended, `${sim}/universe/data`, 'discard');
      put(ended, 'tmp/elanous-test-repo/.git/HEAD', 'ref');
      put(ended, 'tmp/elanous-test-repo/.git/config', 'url = https://github.com/example/project');
      put(ended, 'tmp/elanous-test-login/auth.json', '{\"token\":\"keep\"}');
      put(ended, 'tmp/other-name/data', 'keep');
      put(ended, 'artifacts/result', 'keep');
      put(ended, 'goal.md', 'keep');
      put(live, 'tmp/elanous-test-live/data', 'keep');
      put(live, 'tmp/elanous-test-live-two/data', 'keep');
      const other = join(ctx.universeRoot, 'other-instance');
      const sentinel = join(other, 'elans/runs/untouched/bodies/b/tmp/elanous-test-sentinel/data');
      mkdirSync(dirname(sentinel), { recursive: true }); writeFileSync(sentinel, 'keep');
      const age = (dir: string) => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          const path = join(dir, e.name); if (e.isDirectory()) age(path); else utimesSync(path, old, old);
        }
        utimesSync(dir, old, old);
      };
      age(runs); age(other);
      const policy = { ...loadTestFolderPolicy(), roots: [] };
      const deps = (time: number, inUse: () => string) => ({ now: () => time, uid: process.getuid!(), inUse, freeBytes: () => 0 });
      const blind = runTestFolders({ apply: true, policy, stateRoot: root }, deps(now, () => { throw Error('unreadable'); }));
      assert.equal(blind.removed, 0);
      assert.ok(blind.refused);
      assert.ok(existsSync(join(ended, sim, 'universe/data')));
      const listing = join(root, 'listed.json'), first = openDeletionList(listing, new Date(now), 60);
      const listed = runTestFolders({ apply: true, policy, stateRoot: root, list: first }, deps(now, () => join(live, 'tmp/elanous-test-live')));
      first.save();
      assert.equal(listed.removed, 0);
      assert.ok(existsSync(join(ended, sim, 'universe/data')));
      const later = now + 60 * 60_000, next = openDeletionList(listing, new Date(later), 60);
      const cleaned = runTestFolders({ apply: true, policy, stateRoot: root, list: next }, deps(later, () => join(live, 'tmp/elanous-test-live')));
      next.save();
      assert.equal(cleaned.removed, 1);
      assert.deepEqual(readdirSync(join(ended, sim)), ['simkit-receipt.json']);
      for (const path of [join(ended, 'tmp/elanous-test-repo/.git/config'), join(ended, 'tmp/other-name/data'),
        join(ended, 'artifacts/result'), join(ended, 'goal.md'), join(ended, 'tmp/elanous-test-login/auth.json'),
        join(live, 'tmp/elanous-test-live/data'), join(live, 'tmp/elanous-test-live-two/data'), sentinel]) assert.ok(existsSync(path));
      assert.equal(cleaned.kept['repository with a GitHub remote'], 1);
      assert.equal(cleaned.kept['in use'], 2);
      assert.equal(cleaned.kept['login or key file'], 1);
      ctx.recorder.event('body.tmp.cleaned', { removed: cleaned.removed, kept: cleaned.kept, refused: !!blind.refused });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
