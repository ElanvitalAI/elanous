import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { loadTestFolderPolicy, runTestFolders, testFolderReceiptPath, testFoldersCommand } from '../../../kit/reap/test-folders.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-BODY-TMP-CLEANED', title: 'Ended body test folders go while live runs and results stay',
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
      const policy = { ...loadTestFolderPolicy(), roots: [], work_roots: [], sim_roots: [] };
      const deps = (time: number, inUse: () => string) => ({ now: () => time, uid: process.getuid!(), inUse, freeBytes: () => 0 });
      const blind = runTestFolders({ apply: true, policy, stateRoot: root }, deps(now, () => { throw Error('unreadable'); }));
      assert.equal(blind.removed, 0);
      assert.equal(Boolean(blind.refused), true, `expected unreadable processes to refuse body cleanup; observed refused=${Boolean(blind.refused)}`);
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
      assert.equal(cleaned.removed, 1, `expected 1 ended-body test folder removed; observed ${cleaned.removed}`);
      assert.equal(cleaned.removed, 1);
      const simRemaining = readdirSync(join(ended, sim));
      assert.equal(simRemaining.join(','), 'simkit-receipt.json', `expected only simkit-receipt.json in ended body; observed ${simRemaining.join(',')}`);
      assert.deepEqual(readdirSync(join(ended, sim)), ['simkit-receipt.json']);
      for (const path of [join(ended, 'tmp/elanous-test-repo/.git/config'), join(ended, 'tmp/other-name/data'),
        join(ended, 'artifacts/result'), join(ended, 'goal.md'), join(ended, 'tmp/elanous-test-login/auth.json'),
        join(live, 'tmp/elanous-test-live/data'), join(live, 'tmp/elanous-test-live-two/data'), sentinel]) assert.ok(existsSync(path));
      assert.equal(cleaned.kept['repository with a GitHub remote'], 1);
      assert.equal(cleaned.kept['in use'], 2);
      assert.equal(cleaned.kept['login or key file'], 1);
      // A plain test folder (not just a simkit universe) follows the same listed-first path.
      put(ended, 'tmp/elanous-test-extra/data', 'discard');
      age(join(ended, 'tmp/elanous-test-extra'));
      const extraFirst = openDeletionList(listing, new Date(later), 60);
      runTestFolders({ apply: true, policy, stateRoot: root, list: extraFirst }, deps(later, () => join(live, 'tmp/elanous-test-live')));
      extraFirst.save();
      const extraNext = openDeletionList(listing, new Date(later + 60 * 60_000), 60);
      const extra = runTestFolders({ apply: true, policy, stateRoot: root, list: extraNext }, deps(later + 60 * 60_000, () => join(live, 'tmp/elanous-test-live')));
      extraNext.save();
      assert.equal(extra.removed, 1, 'expected one plain ended-body test folder removed');
      assert.equal(existsSync(join(ended, 'tmp/elanous-test-extra')), false, 'expected plain ended-body test folder absent');
      assert.ok(existsSync(join(ended, sim, 'simkit-receipt.json')));
      assert.ok(existsSync(join(ended, 'artifacts/result')));
      assert.ok(existsSync(join(live, 'tmp/elanous-test-live/data')));
      // Exercise the shipped command and its own list/receipt with a real process naming a run.
      const commandRoot = join(ctx.universeRoot, 'command-instance');
      const commandEnded = join(commandRoot, 'elans/runs/ended-command/bodies/one');
      const commandLive = join(commandRoot, 'elans/runs/live-command/bodies/two');
      put(commandEnded, 'tmp/elanous-test-command/data', 'discard');
      put(commandEnded, 'tmp/simkit/simkit-20261223010203-88/simkit-receipt.json', 'receipt');
      put(commandEnded, 'tmp/simkit/simkit-20261223010203-88/universe/data', 'discard');
      put(commandEnded, 'tmp/elanous-test-repo/.git/config', 'url = https://github.com/example/project');
      put(commandEnded, 'artifacts/result', 'keep');
      put(commandLive, 'tmp/elanous-test-live/data', 'keep');
      put(commandLive, 'tmp/elanous-test-live-two/data', 'keep');
      age(join(commandRoot, 'elans/runs'));
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', join(commandLive, 'tmp/elanous-test-live')], { stdio: 'ignore' });
      try {
        await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        const readChild = () => {
          const ps = spawnSync('ps', ['-p', String(child.pid), '-o', 'args='], { encoding: 'utf8' });
          if (ps.status !== 0) throw Error('live process could not be read');
          return ps.stdout;
        };
        assert.ok(readChild().includes('live-command'), 'expected live process to name live-command');
        let clock = now;
        const commandDeps = { now: () => clock, uid: process.getuid!(), inUse: readChild, freeBytes: () => 0 };
        await testFoldersCommand({ apply: true, json: true }, { stateRoot: commandRoot, policy, deps: commandDeps });
        const receipt = () => JSON.parse(readFileSync(testFolderReceiptPath(commandRoot), 'utf8')) as { removed: number; kept: Record<string, number> };
        assert.equal(receipt().removed, 0, 'expected first command pass to list without deleting');
        clock += 24 * 60 * 60_000;
        await testFoldersCommand({ apply: true, json: true }, { stateRoot: commandRoot, policy, deps: commandDeps });
        const after = receipt();
        assert.equal(after.removed, 2, `expected 2 ended-body test folders removed by command; observed ${after.removed}`);
        assert.equal(existsSync(join(commandEnded, 'tmp/elanous-test-command')), false, 'expected plain test folder absent');
        assert.equal(existsSync(join(commandEnded, 'tmp/simkit/simkit-20261223010203-88/universe')), false, 'expected simkit universe absent');
        for (const path of ['tmp/simkit/simkit-20261223010203-88/simkit-receipt.json', 'tmp/elanous-test-repo/.git/config', 'artifacts/result']) assert.ok(existsSync(join(commandEnded, path)), `expected ${path} kept`);
        for (const path of ['tmp/elanous-test-live/data', 'tmp/elanous-test-live-two/data']) assert.ok(existsSync(join(commandLive, path)), `expected ${path} kept for live run`);
        assert.equal(after.kept['repository with a GitHub remote'], 1);
        assert.equal(after.kept['in use'], 2);
      } finally { child.kill(); }
      ctx.recorder.event('body.tmp.cleaned', { removed: cleaned.removed, kept: cleaned.kept, refused: !!blind.refused });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
