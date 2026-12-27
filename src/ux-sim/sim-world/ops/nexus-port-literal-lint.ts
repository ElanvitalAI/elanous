// Changes: tests only — origin/main already contains the Nexus port-literal gate; this scene supplies real-gate proof for the src, scripts, and plist rejection paths.
// NEXUS-PORT-LITERAL-LINT — Reject PRs introducing new retired Nexus port literals in src, scripts, or plist.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runNexusPortLiteralsGate } from '../../../../scripts/ratchets/nexus-port-literals-new.js';
import { newNexusPortLiterals } from '../../../../scripts/ratchets/nexus-port-literals-new.js';
import { loadNexusPortPolicy, nexusPortPolicyPath } from '../../../nexus/universe-ports.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'NEXUS-PORT-LITERAL-LINT',
    title: 'Reject PRs introducing new retired Nexus port literals in src, scripts, or plist',
    async run(ctx) {
      const repo = join(ctx.universeRoot, `repo-s${ctx.seed}`);
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

      git('init', '-q', '-b', 'main');
      git('config', 'user.email', 'sim@elanous.local');
      git('config', 'user.name', 'SimKit');
      git('config', 'commit.gpgsign', 'false');

      mkdirSync(join(repo, 'graphs/policies'), { recursive: true });
      writeFileSync(
        join(repo, 'graphs/policies/nexus-ports.yaml'),
        readFileSync(join(REPO_ROOT, 'graphs/policies/nexus-ports.yaml'), 'utf8'),
      );
      const activePort = loadNexusPortPolicy(nexusPortPolicyPath(repo)).production.nexus;
      mkdirSync(join(repo, 'src/nexus'), { recursive: true });
      writeFileSync(join(repo, 'src/nexus/legacy.ts'), 'export const legacyPort = 31416;\n');
      git('add', '-A');
      git('commit', '-qm', 'base with legacy literal');

      const runGate = (): { rc: number; out: string } => {
        const lines: string[] = [];
        const rc = runNexusPortLiteralsGate({ cwd: repo, base: 'main', log: (m) => lines.push(m) });
        return { rc, out: lines.join('\n') };
      };

      // U1: exercise the shipped diff parser directly with a synthetic unified=0 diff.
      const syntheticDiff = [
        'diff --git a/src/nexus/new.ts b/src/nexus/new.ts',
        '--- a/src/nexus/new.ts', '+++ b/src/nexus/new.ts', '@@ -0,0 +1,2 @@',
        '+const port = 31416;', '+// retired 31416',
        'diff --git a/scripts/boot.sh b/scripts/boot.sh',
        '--- a/scripts/boot.sh', '+++ b/scripts/boot.sh', '@@ -0,0 +1 @@',
        '+eln nexus run --port 31416',
        'diff --git a/release/nexus.plist b/release/nexus.plist',
        '--- a/release/nexus.plist', '+++ b/release/nexus.plist', '@@ -0,0 +1 @@',
        '+<string>31416</string>',
        'diff --git a/src/nexus/fixtures/sample.ts b/src/nexus/fixtures/sample.ts',
        '--- a/src/nexus/fixtures/sample.ts', '+++ b/src/nexus/fixtures/sample.ts', '@@ -0,0 +1 @@',
        '+const port = 31416;',
      ].join('\n');
      const syntheticOffenders = newNexusPortLiterals(syntheticDiff);
      const expectedOffenders = [
        { file: 'src/nexus/new.ts', line: 1, text: 'const port = 31416;' },
        { file: 'scripts/boot.sh', line: 1, text: 'eln nexus run --port 31416' },
        { file: 'release/nexus.plist', line: 1, text: '<string>31416</string>' },
      ];
      assert.deepEqual(syntheticOffenders, expectedOffenders,
        `synthetic diff: expected ${JSON.stringify(expectedOffenders)}, observed ${JSON.stringify(syntheticOffenders)}`);

      // M1: remove the shipped `scripts/` pathspec. The same PR must become green,
      // proving this scene observes the product's promised rejection rather than only its fixture.
      const mutantRoot = mkdtempSync(join(tmpdir(), 'nexus-port-lint-mutant-'));
      try {
        mkdirSync(join(mutantRoot, 'graphs/policies'), { recursive: true });
        mkdirSync(join(mutantRoot, 'scripts/ratchets'), { recursive: true });
        symlinkSync(join(REPO_ROOT, 'src'), join(mutantRoot, 'src'), 'junction');
        symlinkSync(join(REPO_ROOT, 'node_modules'), join(mutantRoot, 'node_modules'), 'junction');
        copyFileSync(join(REPO_ROOT, 'graphs/policies/nexus-ports.yaml'), join(mutantRoot, 'graphs/policies/nexus-ports.yaml'));
        copyFileSync(join(REPO_ROOT, 'scripts/ratchets/resource-facts-literals.ts'), join(mutantRoot, 'scripts/ratchets/resource-facts-literals.ts'));
        const mutantProduct = join(mutantRoot, 'scripts/ratchets/nexus-port-literals-new.ts');
        const product = readFileSync(join(REPO_ROOT, 'scripts/ratchets/nexus-port-literals-new.ts'), 'utf8');
        if (!product.includes("const GIT_PATHSPECS = ['src/', 'scripts/', '*.plist', '*.plist.*'] as const;")) {
          throw new Error('M1 mutation target not found: update the mutation for the current gate');
        }
        writeFileSync(mutantProduct, product.replace("const GIT_PATHSPECS = ['src/', 'scripts/', '*.plist', '*.plist.*'] as const;", "const GIT_PATHSPECS = ['src/', '*.plist', '*.plist.*'] as const;"));
        mkdirSync(join(mutantRoot, 'scripts/ops'), { recursive: true });
        writeFileSync(join(mutantRoot, 'scripts/ops/mutant-boot.sh'), 'eln nexus run --port 31416\\n');
        const mutantGit = (...args: string[]) => execFileSync('git', args, { cwd: mutantRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        mutantGit('init', '-q', '-b', 'main');
        mutantGit('config', 'user.email', 'sim@elanous.local');
        mutantGit('config', 'user.name', 'SimKit');
        mutantGit('add', 'graphs/policies/nexus-ports.yaml');
        mutantGit('commit', '-qm', 'policy base');
        const mutation = spawnSync('bun', ['scripts/ratchets/nexus-port-literals-new.ts', '--base', 'HEAD'], {
          cwd: mutantRoot, encoding: 'utf8', env: { ...process.env, RATCHET_BASE_REF: undefined, ELANOUS_GATE_BASE_SHA: undefined },
        });
        const mutantRc = mutation.status ?? -1;
        const mutantOut = `${mutation.stdout ?? ''}${mutation.stderr ?? ''}`;
        assert.equal(mutantRc, 0,
          `M1 expected the mutant to miss the scripts literal (rc 0), observed rc=${mutantRc}: ${mutantOut}`);
        assert.ok(mutantOut.includes('no new retired nexus port literal'),
          `M1 expected the mutant's green result, observed: ${mutantOut}`);
      } finally {
        rmSync(mutantRoot, { recursive: true, force: true });
      }

      // C1a: new 31416 literal in src/ is rejected.
      git('checkout', '-qb', 'pr-src', 'main');
      writeFileSync(join(repo, 'src/nexus/door.ts'), 'export const doorPort = 31416;\n');
      git('add', '-A');
      git('commit', '-qm', 'add src literal');
      const srcRes = runGate();
      assert.equal(srcRes.rc, 1, `expected src addition to fail, got rc=${srcRes.rc}: ${srcRes.out}`);
      assert.ok(srcRes.out.includes('src/nexus/door.ts:1'), `expected file:line in output: ${srcRes.out}`);

      // C1b: new 31416 literal in scripts/ is rejected.
      git('checkout', '-qb', 'pr-scripts', 'main');
      mkdirSync(join(repo, 'scripts/ops'), { recursive: true });
      writeFileSync(join(repo, 'scripts/ops/boot.sh'), '#!/bin/sh\neln nexus run --port 31416\n');
      git('add', '-A');
      git('commit', '-qm', 'add scripts literal');
      const scriptsRes = runGate();
      assert.equal(scriptsRes.rc, 1, `expected scripts addition to fail, got rc=${scriptsRes.rc}: ${scriptsRes.out}`);
      assert.ok(scriptsRes.out.includes('scripts/ops/boot.sh:2'), `expected file:line in output: ${scriptsRes.out}`);

      // C1c: new 31416 literal in *.plist is rejected.
      git('checkout', '-qb', 'pr-plist', 'main');
      mkdirSync(join(repo, 'release'), { recursive: true });
      writeFileSync(join(repo, 'release/com.elanous.nexus.plist'), '<plist>\n  <string>31416</string>\n</plist>\n');
      git('add', '-A');
      git('commit', '-qm', 'add plist literal');
      const plistRes = runGate();
      assert.equal(plistRes.rc, 1, `expected plist addition to fail, got rc=${plistRes.rc}: ${plistRes.out}`);
      assert.ok(plistRes.out.includes('release/com.elanous.nexus.plist:2'), `expected file:line in output: ${plistRes.out}`);

      // E1: literals in comments, tests, fixtures, sim-world data, and docs pass.
      git('checkout', '-qb', 'pr-exempt', 'main');
      mkdirSync(join(repo, 'src/nexus/fixtures'), { recursive: true });
      mkdirSync(join(repo, 'src/ux-sim/sim-world/ops'), { recursive: true });
      mkdirSync(join(repo, 'release'), { recursive: true });
      mkdirSync(join(repo, 'docs'), { recursive: true });
      writeFileSync(join(repo, 'src/nexus/clean.ts'), `// 31416 retired\nexport const port = ${activePort}; // was 31416\n`);
      writeFileSync(join(repo, 'src/nexus/door.test.ts'), 'export const testPort = 31416;\n');
      writeFileSync(join(repo, 'src/nexus/fixtures/old.ts'), 'export const fixturePort = 31416;\n');
      writeFileSync(join(repo, 'src/ux-sim/sim-world/ops/sample.ts'), 'export const simPort = 31416;\n');
      writeFileSync(join(repo, 'release/clean.plist'), `<plist>\n  <!-- retired 31416 -->\n  <string>${activePort}</string>\n</plist>\n`);
      writeFileSync(join(repo, 'docs/notes.md'), 'old port 31416\n');
      git('add', '-A');
      git('commit', '-qm', 'exempt literals only');
      const exemptRes = runGate();
      const exemptRepeat = runGate();
      assert.equal(exemptRes.rc, 0, `expected exempt additions to pass, got rc=${exemptRes.rc}: ${exemptRes.out}`);
      assert.equal(exemptRepeat.rc, 0, 'repeated gate run must remain deterministic');

      ctx.recorder.event('nexus-port-literal-lint.checked', {
        srcRc: srcRes.rc,
        scriptsRc: scriptsRes.rc,
        plistRc: plistRes.rc,
        exemptRc: exemptRes.rc,
      });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 5 });

      return { ok: true };
    },
  },
];
