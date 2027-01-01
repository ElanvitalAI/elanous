import { execFileSync } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { checkPluginOnlyRatchet, compareInventory, scanCoreFeatureIdentifiers, type PluginOnlyBaseline } from '../../../../scripts/plugin-only-ratchet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLUGIN_ONLY_BASELINE } from '../../../../scripts/plugin-only-ratchet.js';

const root = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/land/direct-land-identity.ts';
const historical = '4cef30044148062a2c72e41ae93670c4ed16bbc8';
const violation = 'core-feature-hardcode-added:src/ux-sim/sim-world/land/direct-land-identity.ts:comparison:n.node_id:batch-receipt';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-4CEF30044148-PROOF',
  title: 'Plugin-only ratchet detects the historical direct-land identity regression',
  async run(ctx) {
    const suite = 'PLUGIN-ONLY-RATCHET — 신규 실행 코드와 기능 식별자 하드코딩은 동결 목록만 허용';
    const test = 'plugins 코드 파일과 src 기능 식별자는 기준선에서 늘지 않는다';
    const command = ['test', 'test/rules-contract.test.ts', '--test-name-pattern', `${suite} ${test}`];
    const run = spawnSync(process.execPath, command, { cwd: root, encoding: 'utf8', timeout: 180_000, env: { ...process.env, FORCE_COLOR: '0' } });
    const output = (run.stdout ?? '') + (run.stderr ?? '');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    ctx.recorder.event('ratchet.named-test', { head, command, status: run.status, error: run.error?.message, output });
    if (run.status !== 0 || !output.includes(`(pass) ${suite} > ${test}`) || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure(`Expected named PLUGIN-ONLY-RATCHET test to pass once on checkout ${head}; observed status=${run.status}, error=${run.error?.message ?? 'none'}\n${output}`);
    }
    const current = checkPluginOnlyRatchet(root);
    ctx.recorder.event('ratchet.current', { violations: current });
    if (current.length) return simWorldFailure(`Current ratchet failed: ${JSON.stringify(current)}`);

    // Read the original source, not an invented test answer. Missing history fails closed.
    const oldSource = execFileSync('git', ['show', `${historical}:${file}`], { cwd: root, encoding: 'utf8' });
    const currentSource = readFileSync(resolve(root, file), 'utf8');
    const oldEntries = scanCoreFeatureIdentifiers(oldSource, file);
    const currentEntries = scanCoreFeatureIdentifiers(currentSource, file);
    const baseline = JSON.parse(readFileSync(resolve(root, 'scripts/plugin-only-ratchet-baseline.json'), 'utf8')) as PluginOnlyBaseline;
    const oldViolations = compareInventory({ pluginCodeFiles: [], coreFeatureIdentifiers: oldEntries }, baseline);
    const currentViolations = compareInventory({ pluginCodeFiles: [], coreFeatureIdentifiers: currentEntries }, baseline);
    ctx.recorder.event('ratchet.historical-source', { oldViolations, currentViolations });
    if (!oldViolations.includes(violation) || currentViolations.includes(violation)) {
      return simWorldFailure(`Historical source comparison failed: ${JSON.stringify({ oldViolations, currentViolations })}`);
    }
    const fixture = join(ctx.universeRoot, 'ratchet-fixture');
    try {
      mkdirSync(join(fixture, 'plugins'), { recursive: true });
      mkdirSync(join(fixture, 'src', 'harness', 'log', 'run-1'), { recursive: true });
      mkdirSync(join(fixture, 'scripts'), { recursive: true });
      writeFileSync(join(fixture, '.gitignore'), 'src/harness/log/latest\n');
      writeFileSync(join(fixture, 'plugins', '.gitkeep'), '');
      writeFileSync(join(fixture, 'src', '.gitkeep'), '');

      const git = (args: string[]) => execFileSync('git', args, { cwd: fixture, encoding: 'utf8' });
      git(['init']);
      git(['config', 'user.email', 'sim@example.invalid']);
      git(['config', 'user.name', 'Sim World']);
      git(['add', '.gitignore', 'plugins/.gitkeep', 'src/.gitkeep']);
      git(['commit', '-m', 'init']);
      const mainSha = git(['rev-parse', 'HEAD']).trim();
      git(['update-ref', 'refs/remotes/origin/main', mainSha]);

      const fixtureBaseline: PluginOnlyBaseline = {
        schema: 1,
        sourceRef: mainSha,
        pluginCodeFiles: [],
        coreFeatureIdentifiers: [],
      };
      writeFileSync(join(fixture, PLUGIN_ONLY_BASELINE), `${JSON.stringify(fixtureBaseline, null, 2)}\n`);

      symlinkSync('run-1', join(fixture, 'src', 'harness', 'log', 'latest'));
      let ignoredViolations: string[];
      try {
        ignoredViolations = checkPluginOnlyRatchet(fixture);
      } catch (err) {
        return simWorldFailure(`Expected ignored untracked symlink to be skipped with 0 violations, observed error: ${err instanceof Error ? err.message : String(err)}`);
      }
      ctx.recorder.event('ratchet.ignored-symlink', { violations: ignoredViolations });
      if (ignoredViolations.length) {
        return simWorldFailure(`Expected 0 violations with ignored untracked symlink, observed ${JSON.stringify(ignoredViolations)}`);
      }

      const nonIgnoredLink = join(fixture, 'src', 'harness', 'log', 'unignored-link');
      symlinkSync('run-1', nonIgnoredLink);
      let nonIgnoredError = '';
      try {
        checkPluginOnlyRatchet(fixture);
      } catch (err) {
        nonIgnoredError = err instanceof Error ? err.message : String(err);
      } finally {
        rmSync(nonIgnoredLink, { force: true });
      }
      if (!nonIgnoredError.includes('plugin-only inventory does not allow symlinks')) {
        return simWorldFailure(`Expected non-ignored symlink to be rejected, observed ${nonIgnoredError || 'no error'}`);
      }

      const trackedLink = join(fixture, 'plugins', 'tracked-link');
      symlinkSync('.gitkeep', trackedLink);
      git(['add', 'plugins/tracked-link']);
      let trackedError = '';
      try {
        checkPluginOnlyRatchet(fixture);
      } catch (err) {
        trackedError = err instanceof Error ? err.message : String(err);
      } finally {
        git(['rm', '-f', '--cached', 'plugins/tracked-link']);
        rmSync(trackedLink, { force: true });
      }
      if (!trackedError.includes('plugin-only inventory does not allow symlinks')) {
        return simWorldFailure(`Expected tracked symlink to be rejected, observed ${trackedError || 'no error'}`);
      }

      writeFileSync(join(fixture, 'plugins', 'extra.ts'), 'export const extra = 1;\n');
      const idKey = 'featureId';
      writeFileSync(join(fixture, 'src', 'probe.ts'), `export const check = (x: Record<string, string>) => x.${idKey} === 'sample-feature';\n`);
      const addedViolations = checkPluginOnlyRatchet(fixture);
      ctx.recorder.event('ratchet.fixture-additions', { violations: addedViolations });
      const expectedAdded = [
        'plugin-code-added:plugins/extra.ts',
        'core-feature-hardcode-added:src/probe.ts:comparison:x.featureId:sample-feature',
      ];
      if (JSON.stringify(addedViolations) !== JSON.stringify(expectedAdded)) {
        return simWorldFailure(`Expected ${JSON.stringify(expectedAdded)}, observed ${JSON.stringify(addedViolations)}`);
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
