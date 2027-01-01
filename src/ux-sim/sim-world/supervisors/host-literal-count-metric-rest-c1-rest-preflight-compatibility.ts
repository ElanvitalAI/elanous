// HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY — Per-tree ratchet dependencies reload between preflight calls
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPushRatchetPreflight } from '../../../git-fs/ratchet-preflight.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-PREFLIGHT-COMPATIBILITY',
    title: 'Per-tree ratchet dependencies reload between preflight calls',
    async run(ctx) {
      const repo = join(ctx.universeRoot, 'ratchet-tree');
      mkdirSync(repo, { recursive: true });
      git(repo, 'init', '-b', 'main');
      git(repo, 'config', 'user.name', 'SimKit');
      git(repo, 'config', 'user.email', 'simkit@example.test');
      writeFileSync(join(repo, 'README.md'), 'synthetic ratchet tree\n');
      git(repo, 'add', 'README.md');
      git(repo, 'commit', '-m', 'base tree');
      git(repo, 'update-ref', 'refs/remotes/origin/main', git(repo, 'rev-parse', 'HEAD'));
      git(repo, 'checkout', '-b', 'feature/dependent-host-rules');
      mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true });
      mkdirSync(join(repo, 'src'), { recursive: true });
      writeFileSync(join(repo, 'scripts/ratchets/host-literals-new.ts'), "import { enabled } from './host-rule-dependency.js';\nexport const exempt = () => true;\nexport const newHostLiterals = () => enabled ? [] : [{ file: 'src/bad-host.ts', line: 1, text: 'mba' }];\n");
      writeFileSync(join(repo, 'scripts/ratchets/host-rule-dependency.ts'), 'export const enabled = false;\n');
      writeFileSync(join(repo, 'src/bad-host.ts'), "export const target = 'mba';\n");
      git(repo, 'add', '.');
      git(repo, 'commit', '-m', 'tree ratchet with dependency');

      const refused = runPushRatchetPreflight(repo);
      assert.deepEqual(refused.violations, ['[host] src/bad-host.ts: 1'], 'E1: the existing host-literal refusal remains');
      writeFileSync(join(repo, 'scripts/ratchets/host-rule-dependency.ts'), 'export const enabled = true;\n');
      const reloaded = runPushRatchetPreflight(repo);
      assert.equal(reloaded.ok, true, 'C1: the tree ratchet passes after its dependency changes');
      assert.deepEqual(reloaded.violations, [], 'C1: the tree ratchet has no violations after its dependency changes');

      const legacyRepo = join(ctx.universeRoot, 'legacy-host-tree');
      mkdirSync(legacyRepo, { recursive: true });
      git(legacyRepo, 'init', '-b', 'main');
      git(legacyRepo, 'config', 'user.name', 'SimKit');
      git(legacyRepo, 'config', 'user.email', 'simkit@example.test');
      writeFileSync(join(legacyRepo, 'README.md'), 'legacy host ratchet tree\n');
      git(legacyRepo, 'add', 'README.md');
      git(legacyRepo, 'commit', '-m', 'legacy base tree');
      git(legacyRepo, 'update-ref', 'refs/remotes/origin/main', git(legacyRepo, 'rev-parse', 'HEAD'));
      git(legacyRepo, 'checkout', '-b', 'feature/preserved-host-detection');
      mkdirSync(join(legacyRepo, 'src'), { recursive: true });
      writeFileSync(join(legacyRepo, 'src/bad-host.ts'), "export const target = 'msb1';\n");
      git(legacyRepo, 'add', '.');
      git(legacyRepo, 'commit', '-m', 'legacy host literal');
      const preservedHost = runPushRatchetPreflight(legacyRepo);
      assert.equal(preservedHost.ok, false, 'E1: the existing host detector still refuses a committed literal');
      assert.equal(preservedHost.violations.some((v) => v.startsWith('[host]') && v.includes('src/bad-host.ts')), true, 'E1: the existing host detector names the offending file');
      assert.match(preservedHost.message ?? '', /push ratchet-preflight refused/, 'E1: the existing preflight refusal message remains');
      ctx.recorder.event('ratchet-preflight-compatibility', {
        initialViolation: '[host] src/bad-host.ts: 1',
        reloadedViolations: 0,
        preservedHostDetection: true,
        tree: 'ctx.universeRoot/ratchet-tree',
        legacyTree: 'ctx.universeRoot/legacy-host-tree',
      });
      return { ok: true };
    },
  },
];
