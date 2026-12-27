import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runUpdateForInstallation } from '../../../cli/self-update.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CLEAR-SUITE-B54036E9B19E-PROOF',
    title: 'Verify install-vm-self-watch installed rollback and botlab suite findings in an isolated test universe',
    async run(ctx) {
      const repoRoot = resolve(import.meta.dir, '..', '..', '..', '..');
      const universeHome = join(ctx.universeRoot, `home-${ctx.seed}`);
      const universeTmp = join(ctx.universeRoot, `tmp-${ctx.seed}`);
      const prefix = join(universeHome, '.local', 'share', 'elanous');
      const version = '0.2.2-dev.0';
      const oldBuild = `${version}-666816bf2691`;
      const otherBuild = `${version}-bbbbbbbbbbbb`;
      const newBuild = '0.2.3-dev.0-aaaaaaaaaaaa';
      const current = join(prefix, 'current');
      const installedPackage = join(prefix, 'versions', oldBuild, 'node_modules', 'elanous');
      const releaseDir = join(ctx.universeRoot, `releases-${ctx.seed}`, 'download', `v${version}`);
      const latestDir = join(ctx.universeRoot, `releases-${ctx.seed}`, 'latest', 'download');

      mkdirSync(universeTmp, { recursive: true });
      mkdirSync(join(installedPackage, 'bin'), { recursive: true });
      mkdirSync(join(installedPackage, 'scripts', 'botlab'), { recursive: true });
      mkdirSync(join(prefix, 'versions', otherBuild, 'node_modules', 'elanous', 'scripts', 'botlab'), { recursive: true });
      mkdirSync(join(prefix, 'versions', newBuild), { recursive: true });
      mkdirSync(releaseDir, { recursive: true });
      mkdirSync(latestDir, { recursive: true });
      symlinkSync(join(repoRoot, 'src'), join(installedPackage, 'src'));
      writeFileSync(join(installedPackage, 'scripts', 'botlab', 'bot-canary.ts'), '');
      symlinkSync(`versions/${oldBuild}`, current);
      writeFileSync(
        join(prefix, 'install.json'),
        JSON.stringify({
          version,
          versionDir: `versions/${oldBuild}`,
          source: `file://${join(ctx.universeRoot, `releases-${ctx.seed}`)}`,
        }),
      );

      const versionInstallSh = join(releaseDir, 'install.sh');
      writeFileSync(
        versionInstallSh,
        [
          '#!/usr/bin/env bash',
          'set -eu',
          `ln -sfn "versions/${otherBuild}" "$HOME/.local/share/elanous/current"`,
          `printf '{"version":"${version}","versionDir":"versions/${otherBuild}","source":"file://${join(ctx.universeRoot, `releases-${ctx.seed}`)}"}\\n' > "$HOME/.local/share/elanous/install.json"`,
        ].join('\n'),
      );
      chmodSync(versionInstallSh, 0o755);

      const latestInstallSh = join(latestDir, 'install.sh');
      writeFileSync(
        latestInstallSh,
        [
          '#!/usr/bin/env bash',
          'set -eu',
          `ln -sfn "versions/${newBuild}" "$HOME/.local/share/elanous/current"`,
          `printf '{"version":"0.2.3-dev.0","versionDir":"versions/${newBuild}","source":"file://${join(ctx.universeRoot, `releases-${ctx.seed}`)}"}\\n' > "$HOME/.local/share/elanous/install.json"`,
        ].join('\n'),
      );
      chmodSync(latestInstallSh, 0o755);

      const prevHome = process.env.HOME;
      const prevReleaseBase = process.env.ELANOUS_RELEASE_BASE;
      try {
        process.env.HOME = universeHome;
        process.env.ELANOUS_RELEASE_BASE = `file://${join(ctx.universeRoot, `releases-${ctx.seed}`)}`;

        // C1 part 1: real runUpdateForInstallation updates and rolls back in the isolated universe.
        const releaseEnv = { ...process.env, HOME: universeHome, ELANOUS_RELEASE_BASE: `file://${join(ctx.universeRoot, `releases-${ctx.seed}`)}` };
        const updated = await runUpdateForInstallation({ json: true }, { cliRoot: installedPackage, env: releaseEnv });
        assert.equal(updated.exitCode, 0, `expected self-update exitCode 0, got ${updated.exitCode}: ${JSON.stringify(updated)}`);
        assert.equal(readlinkSync(current), `versions/${newBuild}`);

        const rolledBack = await runUpdateForInstallation({ json: true, version }, { cliRoot: installedPackage, env: releaseEnv });
        assert.equal(rolledBack.exitCode, 0, `expected rollback self-update exitCode 0, got ${rolledBack.exitCode}: ${JSON.stringify(rolledBack)}`);
        assert.equal(readlinkSync(current), `versions/${otherBuild}`);

        // C1 part 2: focused botlab regression test passes in the isolated test universe.
        const testRun = spawnSync(
          process.execPath,
          [
            'test',
            'scripts/botlab/install-vm-self-watch.test.ts',
            '--test-name-pattern',
            'restores the exact build after the real installed CLI updates and rolls back',
          ],
          {
            cwd: repoRoot,
            encoding: 'utf8',
            env: { ...process.env, TMPDIR: universeTmp },
          },
        );
        const testOut = `${testRun.stdout ?? ''}\n${testRun.stderr ?? ''}`;
        assert.equal(testRun.status, 0, `botlab rollback test failed (status ${testRun.status}):\n${testOut.slice(-1200)}`);
        assert.ok(testOut.includes('1 pass'), `expected '1 pass' in test output:\n${testOut.slice(-600)}`);

        ctx.recorder.event('clear-suite.verified', {
          scene: ctx.scenarioId,
          updatedTarget: newBuild,
          rolledBackTarget: otherBuild,
          testStatus: testRun.status,
        });
        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('GOAL-CLEAR-SUITE-B54036E9B19E-PROOF verification failed', msg);
      } finally {
        if (prevHome === undefined) delete process.env.HOME;
        else process.env.HOME = prevHome;
        if (prevReleaseBase === undefined) delete process.env.ELANOUS_RELEASE_BASE;
        else process.env.ELANOUS_RELEASE_BASE = prevReleaseBase;
      }
    },
  },
];
