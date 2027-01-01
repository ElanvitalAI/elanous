// FU-EDGE-PUBLIC-TREE-IMPORT-BEFORE-LAND-C1 — Landing ratchet compares --pre-cut and --changed-files against main and rejects new desktop imports
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'scripts/ratchets/public-tree-import.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-EDGE-PUBLIC-TREE-IMPORT-BEFORE-LAND-C1',
    title: 'Landing ratchet compares --pre-cut and --changed-files against main and rejects new desktop imports',
    async run(ctx) {
      if (!resolveAlwaysRatchetTests(repo).includes(testFile)) return simWorldFailure('ratchet not wired', testFile);
      const root = mkdtempSync(join(ctx.universeRoot, 'public-import-c1-'));
      const run = (cmd: string, args: string[]) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_GATE_BASE_SHA: 'main' }, timeout: 60_000 });
      const git = (...args: string[]) => { const result = run('git', args); if (result.status !== 0) throw new Error(result.stderr); };
      const put = (path: string, text: string) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
      put('release/public-export.yaml', 'include: [apps/pwa/**, src/**]\nexclude: [src/desktop/**]\n');
      put('src/desktop/relay.ts', 'export const relay = 1;\n');
      put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay;\n");
      put('apps/pwa/src/old-pwa.ts', "import { relay } from '../../../src/desktop/relay';\nexport const oldPwa = relay;\n");
      put('apps/pwa/src/page.ts', 'export const page = 1;\n');
      git('add', '-A'); git('commit', '-qm', 'main'); git('checkout', '-qb', 'pr');
      const check = () => run(process.execPath, ['test', join(repo, testFile)]);

      const clean = check();
      put('src/decisions/old.ts', "import { relay } from '../desktop/relay';\nexport const old = relay + 1;\n");
      put('apps/pwa/src/old-pwa.ts', "import { relay } from '../../../src/desktop/relay';\nexport const oldPwa = relay + 1;\n");
      git('add', '-A'); git('commit', '-qm', 'touch files with pre-existing private imports');
      const touched = check();

      // A sandbox can read main but cannot register a worktree. Simulate only that
      // external git failure; every other git operation still uses the real binary.
      const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
      const fakeBin = join(root, 'sandbox-bin');
      mkdirSync(fakeBin);
      const gitShim = join(fakeBin, 'git');
      const marker = join(root, 'sandbox-git-calls');
      writeFileSync(gitShim, `#!/bin/sh\nif [ "$1" = worktree ] && [ "$2" = add ]; then\n  echo worktree-add >> "$SANDBOX_GIT_MARKER"\n  echo 'read-only worktree registry' >&2\n  exit 1\nfi\nif [ "$1" = archive ]; then\n  ${JSON.stringify(realGit)} "$@" || exit $?\n  echo archive-success >> "$SANDBOX_GIT_MARKER"\n  exit 0\nfi\nexec ${JSON.stringify(realGit)} "$@"\n`);
      chmodSync(gitShim, 0o755);
      const sandboxed = spawnSync(process.execPath, ['test', join(repo, testFile)], {
        cwd: root, encoding: 'utf8', timeout: 60_000,
        env: { ...process.env, ELANOUS_GATE_BASE_SHA: 'main', PATH: `${fakeBin}:${process.env.PATH}`, SANDBOX_GIT_MARKER: marker },
      });
      const sandboxCalls = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n') : [];
      ctx.recorder.event('public-import-archive-fallback', { status: sandboxed.status, calls: sandboxCalls });
      if (sandboxed.status !== 0 || sandboxCalls.join(',') !== 'worktree-add,archive-success') return simWorldFailure(`expected unchanged imports to pass after failed worktree add and successful archive; observed exit ${sandboxed.status}, calls ${JSON.stringify(sandboxCalls)}: ${sandboxed.stdout}${sandboxed.stderr}`, 'archive fallback');

      put('apps/pwa/src/page.ts', "import { relay } from '../../../src/desktop/relay';\nexport const page = relay;\n");
      git('add', '-A'); git('commit', '-qm', 'introduce pwa import');
      const brokenPwa = check();

      put('apps/pwa/src/page.ts', 'export const page = 1;\n');
      put('src/decisions/new.ts', "import { relay } from '../desktop/relay';\nexport const added = relay;\n");
      git('add', '-A'); git('commit', '-qm', 'introduce public src import');
      const brokenChanged = check();

      const pwaText = brokenPwa.stdout + brokenPwa.stderr;
      const changedText = brokenChanged.stdout + brokenChanged.stderr;
      ctx.recorder.event('public-import-ratchet-c1', { clean: clean.status, touched: touched.status, brokenPwa: brokenPwa.status, brokenChanged: brokenChanged.status });
      if (clean.status !== 0 || touched.status !== 0 || brokenPwa.status !== 1 || !pwaText.includes('apps/pwa/src/page.ts') || !pwaText.includes('src/desktop/relay') || brokenChanged.status !== 1 || !changedText.includes('src/decisions/new.ts') || !changedText.includes('src/desktop/relay')) {
        return simWorldFailure('landing ratchet did not compare pre-cut and changed-files against main', JSON.stringify({ clean: clean.status, touched: touched.status, brokenPwa: brokenPwa.status, brokenChanged: brokenChanged.status, pwaText, changedText }));
      }
      return { ok: true };
    },
  },
];
