import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GIT_LOCATION_ENV_KEYS } from '../../../git-fs/location-env.js';
import { PROBES } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, parseProbe, probeScript } from '../../../kit/host-readiness/index.js';
import { installCapsulePush } from '../../../worker/capsule-pre-push.js';
import type { SimWorldScenario } from '../types.js';

// 12-22: a push from a fleet worktree ran the rules test, whose fixture «git init» and «git config» followed the hook's GIT_DIR into
// the repository every worktree on the host shares. Commits took the fixture's name and every worktree read as bare.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRE-PUSH-SHARED-CONFIG-CLEAN',
  title: 'A fixture repository made by a test during a push does not write into the shared git config, and readiness names a config that was',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'shared-config-'));
    const shared = join(root, 'repo.git');
    const cwd = join(root, 'tree');
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const key of GIT_LOCATION_ENV_KEYS) delete env[key];
    const git = (at: string, ...args: string[]) => execFileSync('git', args, { cwd: at, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(root, 'init', '-q', '--bare', shared);
    git(root, 'init', '-q', '--bare', join(root, 'destination.git'));
    git(shared, 'config', 'user.name', 'Worker');
    git(shared, 'config', 'user.email', 'worker@example.com');
    git(shared, 'worktree', 'add', '-q', '--orphan', '-b', 'main', cwd);
    mkdirSync(join(cwd, 'scripts/ratchets'), { recursive: true });
    mkdirSync(join(cwd, 'test'));
    // The same calls as the rules test: Bun.spawnSync without an env of its own.
    writeFileSync(join(cwd, 'test/rules-contract.test.ts'), `
      import { expect, test } from 'bun:test';
      import { mkdtempSync } from 'node:fs';
      test('fixture', () => {
        const at = mkdtempSync(${JSON.stringify(join(root, 'fixture-'))});
        const git = (...args: string[]) => Bun.spawnSync(['git', '-C', at, ...args]).stdout.toString().trim();
        git('init', '-q');
        git('config', 'user.name', 'rules-review-sim');
        git('config', 'user.email', 'rules-review-sim@example.invalid');
        expect(git('config', '--file', at + '/.git/config', '--get', 'user.name')).toBe('rules-review-sim');
      });
    `);
    writeFileSync(join(cwd, 'scripts/ratchets/always-ratchets.test.ts'), "import { test } from 'bun:test';\ntest('ratchets', () => {});\n");
    writeFileSync(join(cwd, 'scripts/ci-isolation-hardcode-gate.ts'), 'process.exit(0);\n');
    writeFileSync(join(cwd, 'scripts/ci-typecheck-changed.ts'), 'process.exit(0);\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'base');
    git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    installCapsulePush(cwd);
    writeFileSync(join(cwd, 'change.ts'), 'export {};\n');
    git(cwd, 'add', '-A');
    git(cwd, 'commit', '-qm', 'change');

    const line = probeScript({ ...loadReadinessPolicy(), repoPaths: ['apart'] }).split('\n').filter(l => l.includes('echo "git_name=') || l.includes('git_shared_stray=')).join('\n');
    const identity = (tree = cwd) => {
      const probe = parseProbe(execFileSync('sh', ['-c', 'R="$1"\n' + line, 'probe', tree], { env: { ...env, HOME: root }, encoding: 'utf8' }));
      const judge = PROBES.probeGitIdentity;
      if (typeof judge !== 'function') throw new Error('git identity probe is not registered');
      const { ok, value } = judge(probe, { hqVersion: null, maxPatchLag: 0 });
      return { ok, value };
    };
    const config = join(shared, 'config');
    const before = readFileSync(config, 'utf8');
    const pushed = spawnSync('git', ['push', '-q', join(root, 'destination.git'), 'HEAD:refs/heads/change'], { cwd, env, encoding: 'utf8' });
    const clean = { push: pushed.status, unchanged: readFileSync(config, 'utf8') === before, readiness: identity() };

    // What the two hosts looked like. Readiness must refuse them and name the keys.
    const polluted = (file: string, tree: string, ...keys: [string, string][]) => {
      const original = readFileSync(file, 'utf8');
      for (const [key, value] of keys) git(root, 'config', '--file', file, key, value);
      const { ok, value } = identity(tree);
      writeFileSync(file, original);
      return ok ? 'ready' : value;
    };
    const bare: [string, string] = ['core.bare', 'true'], worktree: [string, string] = ['core.worktree', cwd];
    // A plain checkout has no per-worktree config and is never bare. A bare repository that owns worktrees is normal.
    const plain = join(root, 'plain'), hub = join(root, 'hub.git'), hubTree = join(root, 'hub-tree');
    const apart = join(root, 'apart'), apartGit = join(root, 'apart-store'); // a checkout whose git folder is somewhere else
    git(root, 'clone', '-q', cwd, plain);
    git(root, 'clone', '-q', '--bare', cwd, hub);
    git(root, 'clone', '-q', '--separate-git-dir', apartGit, cwd, apart);
    // A clone does not copy the name, and the host may have none of its own.
    for (const tree of [plain, hub, apart]) { git(tree, 'config', 'user.name', 'Worker'); git(tree, 'config', 'user.email', 'worker@example.com'); }
    git(hub, 'worktree', 'add', '-q', '--detach', hubTree);
    // A bare repository can also have an index and reflogs; neither proves it has a main checkout.
    git(hub, 'config', 'core.logallrefupdates', 'true');
    git(root, '--git-dir', hub, '--work-tree', hubTree, 'read-tree', 'HEAD');
    const linked = join(root, 'linked'), apartLinked = join(root, 'apart-linked');
    git(plain, 'worktree', 'add', '-q', '--detach', linked);
    git(apart, 'worktree', 'add', '-q', '--detach', apartLinked);
    const stray = {
      both: polluted(config, cwd, worktree, bare), worktreeOnly: polluted(config, cwd, worktree), bareOnly: polluted(config, cwd, bare),
      plain: polluted(join(plain, '.git/config'), plain), plainBareOnly: polluted(join(plain, '.git/config'), plain, bare),
      plainWorktreeOnly: polluted(join(plain, '.git/config'), plain, worktree), bareHub: polluted(join(hub, 'config'), hubTree),
      apart: polluted(join(apartGit, 'config'), apart), apartBareOnly: polluted(join(apartGit, 'config'), apart, bare),
      linkedClean: polluted(join(plain, '.git/config'), linked), linkedBare: polluted(join(plain, '.git/config'), linked, bare),
      apartLinkedClean: polluted(join(apartGit, 'config'), apartLinked), apartLinkedBare: polluted(join(apartGit, 'config'), apartLinked, bare),
    };
    // Run the complete shipped probe once, with only outside tools replaced and all state inside the universe.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['eln', 'elanous', 'sudo', 'tailscale', 'codex', 'gh']) {
      const stub = join(bin, tool); writeFileSync(stub, '#!/bin/sh\nexit 1\n'); chmodSync(stub, 0o755);
    }
    const original = readFileSync(join(apartGit, 'config'), 'utf8');
    git(root, 'config', '--file', join(apartGit, 'config'), 'core.bare', 'true');
    const policy = loadReadinessPolicy();
    const full = spawnSync('sh', ['-c', probeScript({ ...policy, repoPaths: ['apart-linked', 'apart'],
      sweep: { ...policy.sweep, pathPrefix: bin } })], {
      env: { ...env, HOME: root, ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: join(root, 'config') },
      encoding: 'utf8', timeout: 30_000,
    });
    writeFileSync(join(apartGit, 'config'), original);
    const fullLinkedBare = full.status === 0 ? parseProbe(full.stdout).git_shared_stray : `probe failed: ${full.status}`;
    const actual = { clean, fullLinkedBare, stray };
    ctx.recorder.event('capsule.shared-config', actual);
    const expected = {
      clean: { push: 0, unchanged: true, readiness: { ok: true, value: 'Worker <worker@example.com>' } },
      fullLinkedBare: 'core.bare',
      stray: {
        both: 'shared git config polluted: core.worktree,core.bare', worktreeOnly: 'shared git config polluted: core.worktree',
        bareOnly: 'shared git config polluted: core.bare', plain: 'ready', plainBareOnly: 'shared git config polluted: core.bare',
        plainWorktreeOnly: 'shared git config polluted: core.worktree', bareHub: 'ready',
        apart: 'ready', apartBareOnly: 'shared git config polluted: core.bare',
        linkedClean: 'ready', linkedBare: 'shared git config polluted: core.bare',
        apartLinkedClean: 'ready', apartLinkedBare: 'shared git config polluted: core.bare',
      },
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return { ok: false, reason: 'The shared git config was not protected', diff: JSON.stringify(actual) + pushed.stderr.slice(-600) };
    return { ok: true };
  },
}];
