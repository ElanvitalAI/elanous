// 12-31: 47 of 52 ended folders on a full server stayed as «login or key file». Each held a built desktop app, and the app carries the repository's own public key.
// Real: the clean-up pass, git, the folders. Made up: the server's name, the free space and origin's answer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge } from '../../../kit/reap/hand-wt-age.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { workspaceCommand } from '../../../worker/capsule-workspace-store.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const APP = 'apps/desktop/dist/repo', KEY = 'catalog/signing/catalog-public.pem', RECIPE = 'graphs/credential-renewal.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-BUILT-COPY-HOLDS-NO-LOGIN',
  title: 'An ended folder with a built app goes, and one with a login of its own stays',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), repo = join(home, 'repo'), root = join(home, 'hands'), state = join(home, 'state');
    const put = (at: string, name: string, text: string) => { mkdirSync(dirname(join(at, name)), { recursive: true }); writeFileSync(join(at, name), text); };
    mkdirSync(repo, { recursive: true }); mkdirSync(root, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.name', 'Sim'); git(repo, 'config', 'user.email', 'sim@example.test');
    put(repo, '.gitignore', 'dist/\n'); put(repo, KEY, 'the public half\n'); put(repo, RECIPE, 'renew: true\n');
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const sha = git(repo, 'rev-parse', 'HEAD');
    const make = (name: string, change?: (tree: string) => void) => {
      const tree = join(home, 'fleet-work', `fc-${name}`, 'tree'); mkdirSync(dirname(tree), { recursive: true });
      git(repo, 'worktree', 'add', '-qb', name, tree); writeFileSync(join(dirname(tree), 'launch.pid'), '999999999\n');
      put(tree, `${APP}/${KEY}`, 'the public half\n'); put(tree, `${APP}/${RECIPE}`, 'renew: true\n'); change?.(tree); return tree;
    };
    const built = make('built');
    // Its commit is a branch at the forge, and HQ has not said that it holds it.
    const forgeOnly = make('forge-only', t => git(t, 'commit', '--allow-empty', '-qm', 'pushed, not at HQ')), pushed = git(forgeOnly, 'rev-parse', 'HEAD');
    const stays = {
      otherContent: make('other-content', t => put(t, `${APP}/${KEY}`, 'a private half\n')),
      sameLength: make('same-length', t => put(t, `${APP}/${KEY}`, 'the publik half\n')),
      noTrackedTwin: make('no-twin', t => put(t, `${APP}/.env`, 'made-up\n')),
      link: make('link', t => symlinkSync(join(t, KEY), join(t, APP, 'link.pem'))),
      elsewhere: make('elsewhere', t => put(t, `dist/${KEY}`, 'the public half\n')),
    };
    const policy = loadHandWtAgePolicy();
    const pass = (now: Date) => {
      const list = openDeletionList(join(state, 'list.json'), now, policy.listedForMin);
      const receipt = runHandWtAge({ root, homeDir: home, stateRoot: state, apply: true, policy, list }, { ...liveHandWtAgeDeps, now: () => now, freeMb: () => 111, busyPaths: () => [], hqHost: () => null,
        git: (args: readonly string[], cwd: string, timeout?: number, env?: Readonly<Record<string, string>>) =>
          args[0] === 'remote' && args[1] === 'get-url' ? { status: 0, stdout: 'https://github.com/sim/repo.git' }
            : args[0] === 'ls-remote' ? { status: 0, stdout: `${sha}\trefs/heads/main\n${pushed}\trefs/heads/forge-only\n` } : liveHandWtAgeDeps.git(args, cwd, timeout, env) });
      list.save(); return receipt;
    };
    const hq = (action: string, ids?: string[]) => workspaceCommand(action, state, { fleet: join(home, 'fleet-work'), ids }) as { commits?: string[]; held?: number };
    try {
      assert.deepEqual([...hq('unsaved').commits!].sort(), [sha, pushed].sort(), 'HQ is asked about both commits');
      assert.equal(hq('held', [sha]).held, 1); assert.deepEqual(hq('unsaved').commits, [pushed], 'a held commit is not asked again');
      pass(new Date('2029-12-24T00:00:00Z'));
      const first = pass(new Date('2030-01-01T00:00:00Z'));
      assert.equal(existsSync(built), true, 'a name a week old deletes nothing'); assert.equal(first.kept['not-listed-before'], 2);
      const second = pass(new Date('2030-01-01T02:00:00Z'));
      assert.equal(existsSync(forgeOnly), true, 'a folder HQ does not hold is gone'); assert.equal(second.kept['hq-unavailable'], 1);
      ctx.recorder.event('built-copy', { first: first.kept, second: second.kept, removed: second.removed.length });
      assert.equal(existsSync(built), false, 'the folder with the built app stays');
      for (const [why, tree] of Object.entries(stays)) assert.equal(existsSync(tree), true, `${why}: a login of its own is gone`);
      assert.equal(second.kept['login or key file'], Object.keys(stays).length);
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'the built app decides wrongly over an ended folder', diff: error instanceof Error ? error.message : String(error) }; }
  },
}];
