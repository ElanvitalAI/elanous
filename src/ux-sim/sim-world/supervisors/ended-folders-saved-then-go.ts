// Partial evidence: an unclear Git count must never authorize deletion.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepWorkspaceGc, workspaceGcPolicy } from '../../../worker/capsule-workspace-gc.js';
import { openWorkspaceStore } from '../../../worker/capsule-workspace-store.js';
import { leftoverRoots } from '../../../worker/leftover-copies.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENDED-FOLDERS-SAVED-THEN-GO', title: 'Unclear commit checks keep finished folders',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'unclear-count'), bin = join(root, 'bin'), trees = join(root, 'trees');
    const tree = join(trees, 'finished'), state = join(root, 'state'), mode = join(root, 'answer');
    const oldPath = process.env.PATH;
    try {
      mkdirSync(bin, { recursive: true }); mkdirSync(trees, { recursive: true });
      const gitPath = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
      const git = (...args: string[]) => execFileSync(gitPath, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q', tree); git('-C', tree, 'config', 'user.name', 'Sim'); git('-C', tree, 'config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(tree, 'file'), 'saved\n'); git('-C', tree, 'add', 'file'); git('-C', tree, 'commit', '-qm', 'base');
      git('-C', tree, 'update-ref', 'refs/remotes/origin/main', git('-C', tree, 'rev-parse', 'HEAD'));
      writeFileSync(join(bin, 'git'), `#!/bin/sh\ncase "$*" in *' rev-list --count '*) cat ${JSON.stringify(mode)}; exit 0;; esac\nexec ${JSON.stringify(gitPath)} "$@"\n`);
      chmodSync(join(bin, 'git'), 0o755); process.env.PATH = `${bin}:${oldPath}`;
      const store = openWorkspaceStore(state);
      try {
        store.port.registerRoot!(trees, 'mission-workdir');
        const policy = workspaceGcPolicy(state);
        for (const answer of ['', 'unknown\n', '1 broken\n', '']) {
          writeFileSync(mode, answer);
          const summary = sweepWorkspaceGc(store.port, policy, Date.now() + policy.ttl + policy.grace + 1);
          assert.equal(existsSync(tree), true, 'unclear count retains folder');
          assert.ok(store.port.row!(tree), `unclear count row exists ${JSON.stringify(summary)}`);
          assert.equal(store.port.row!(tree)?.keepReason, 'git-check-failed', 'unclear count retains row with reason');
        }
        ctx.recorder.event('unclear-commit-count', { checks: 'empty, unknown, broken, retry' });
      } finally { store.close(); }
      process.env.PATH = oldPath; unlinkSync(join(bin, 'git'));
      const repo = join(root, 'repo'), batch = join(root, 'fleet'), hqHome = join(root, 'hq'), hqRepo = join(hqHome, 'elanous-hq', 'repo.git');
      mkdirSync(repo); mkdirSync(batch); mkdirSync(join(hqHome, 'elanous-hq'), { recursive: true });
      git('init', '-q', repo); git('-C', repo, 'config', 'user.name', 'Sim'); git('-C', repo, 'config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'file'), 'base\n'); git('-C', repo, 'add', 'file'); git('-C', repo, 'commit', '-qm', 'base');
      git('-C', repo, 'update-ref', 'refs/remotes/origin/main', git('-C', repo, 'rev-parse', 'HEAD'));
      git('init', '-q', '--bare', hqRepo);
      const make = (name: string) => {
        const path = join(batch, name); git('-C', repo, 'worktree', 'add', '-q', '--detach', path);
        writeFileSync(join(path, 'file'), `${name}\n`); git('-C', path, 'commit', '-qam', name);
        return { path, sha: git('-C', path, 'rev-parse', 'HEAD') };
      };
      const good = make('good'), refused = make('refused'), wrong = make('wrong'), dirty = make('dirty');
      const key = make('key-name'), login = make('login-name');
      writeFileSync(join(key.path, 'sample.pem'), 'synthetic fixture\n');
      git('-C', key.path, 'add', 'sample.pem'); git('-C', key.path, 'commit', '-qm', 'key named fixture');
      key.sha = git('-C', key.path, 'rev-parse', 'HEAD');
      writeFileSync(join(login.path, 'auth.json'), 'synthetic fixture\n');
      git('-C', login.path, 'add', 'auth.json'); git('-C', login.path, 'commit', '-qm', 'login named fixture');
      login.sha = git('-C', login.path, 'rev-parse', 'HEAD');
      // A child harness copy, discovered by the same roots production uses for leftovers.
      const childState = join(root, '.elanous');
      const childRoot = join(childState, 'worktrees', 'capsule-finished', 'child.worktrees');
      mkdirSync(childRoot, { recursive: true });
      const childPath = join(childRoot, 'finished');
      git('-C', repo, 'worktree', 'add', '-q', '--detach', childPath);
      writeFileSync(join(childPath, 'file'), 'child finished\n');
      git('-C', childPath, 'commit', '-qam', 'child finished');
      const childSha = git('-C', childPath, 'rev-parse', 'HEAD');
      writeFileSync(join(dirty.path, 'file'), 'unfinished\n');
      const config = join(root, 'config'); mkdirSync(config); writeFileSync(join(config, 'federation.yaml'), 'hq:\n  authorityLocation: synthetic-hq\n');
      setElanousConfigDir(config);
      const marker = join(root, 'transport-mode');
      // Fake only SSH: the real receiver script writes and reads refs in the fake HQ repository.
      writeFileSync(join(bin, 'ssh'), `#!/bin/sh\ncase "$(cat ${JSON.stringify(marker)})" in refused) exit 1;; wrong) echo wrong; exit 0;; esac\nfor script do :; done\nHOME=${JSON.stringify(hqHome)} exec sh -c "$script"\n`);
      chmodSync(join(bin, 'ssh'), 0o755); process.env.PATH = `${bin}:${oldPath}`;
      const saveStore = openWorkspaceStore(join(root, 'save-state'));
      try {
        saveStore.port.registerRoot!(batch, 'mission-workdir');
        for (const child of leftoverRoots(childState, { tmp: [] })) saveStore.port.registerRoot!(child, 'mission-workdir');
        const policy = { ...workspaceGcPolicy(join(root, 'save-state')), hqSaveHosts: [hostname().toLowerCase()] };
        const future = Date.now() + policy.ttl + policy.grace + 1;
        writeFileSync(marker, 'ok'); sweepWorkspaceGc(saveStore.port, { ...policy, hqSaveHosts: [] }, future);
        assert.equal(existsSync(good.path), true, 'disabled by default retains unpublished folder');
        assert.equal(saveStore.port.row!(good.path)?.keepReason, 'unpushed-commits');
        assert.equal(existsSync(childPath), true, 'C4 child remains before HQ save');
        const childReason = saveStore.port.row!(childPath)?.keepReason;
        assert.equal(childReason, 'unpushed-commits', `C4 expected discovered child reason unpushed-commits, observed ${String(childReason)}`);
        writeFileSync(marker, 'refused'); sweepWorkspaceGc(saveStore.port, policy, future);
        assert.equal(existsSync(refused.path), true); assert.equal(saveStore.port.row!(refused.path)?.keepReason, 'hq-no-answer', 'failed HQ save retains reason');
        writeFileSync(marker, 'wrong'); sweepWorkspaceGc(saveStore.port, policy, future);
        assert.equal(existsSync(wrong.path), true); assert.equal(saveStore.port.row!(wrong.path)?.keepReason, 'hq-no-answer');
        writeFileSync(marker, 'ok'); sweepWorkspaceGc(saveStore.port, policy, future);
        assert.equal(existsSync(good.path), false, 'C1 verified HQ copy permits removal');
        assert.equal(git('--git-dir=' + hqRepo, 'rev-parse', `refs/elanous/reaped/${good.sha}`), good.sha, 'C1 HQ keep ref reads back exact id');
        assert.equal(existsSync(key.path), false, 'key-named tracked fixture does not prevent removal');
        assert.equal(git('--git-dir=' + hqRepo, 'show', `refs/elanous/reaped/${key.sha}:sample.pem`), 'synthetic fixture', 'key-named fixture saved at HQ');
        assert.equal(existsSync(login.path), false, 'login-named tracked fixture does not prevent removal');
        assert.equal(git('--git-dir=' + hqRepo, 'show', `refs/elanous/reaped/${login.sha}:auth.json`), 'synthetic fixture', 'login-named fixture saved at HQ');
        assert.equal(existsSync(childPath), false, 'C4 finished capsule child is removed after HQ save');
        assert.equal(git('--git-dir=' + hqRepo, 'rev-parse', `refs/elanous/reaped/${childSha}`), childSha, 'C4 HQ keep ref reads back child commit');
        assert.equal(readFileSync(join(dirty.path, 'file'), 'utf8'), 'unfinished\n', 'dirty work stays');
        assert.equal(saveStore.port.row!(dirty.path)?.keepReason, 'uncommitted-edits');
        sweepWorkspaceGc(saveStore.port, policy, future);
        assert.equal(existsSync(good.path), false, 'repeated cleanup is safe');
      } finally { saveStore.close(); }
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { process.env.PATH = oldPath; resetElanousConfigDir(); }
  },
}];
