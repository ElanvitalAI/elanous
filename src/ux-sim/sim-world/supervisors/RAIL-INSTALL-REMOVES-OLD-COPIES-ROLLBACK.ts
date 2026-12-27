// A failed rail boot restores the previous install and must not start old-copy cleanup.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-INSTALL-REMOVES-OLD-COPIES-ROLLBACK',
  title: 'A rolled-back install leaves every old copy untouched',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rollback-install');
    const checkout = join(root, 'checkout'), installRoot = join(root, 'install'), versions = join(installRoot, 'versions');
    const previous = '0.4.1-aaaaaaaaaaaa', next = '0.4.2-bbbbbbbbbbbb';
    const sha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    mkdirSync(join(checkout, 'scripts'), { recursive: true });
    writeFileSync(join(checkout, 'scripts', 'install.sh'), '# synthetic installer\n');
    for (const name of ['0.3.0-111111111111', '0.3.1-222222222222', previous, '.deleting-interrupted']) {
      mkdirSync(join(versions, name, 'node_modules', 'elanous', 'bin'), { recursive: true });
      writeFileSync(join(versions, name, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), `copy:${name}\n`);
    }
    symlinkSync(`versions/${previous}`, join(installRoot, 'current'));
    writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.1', versionDir: `versions/${previous}`, commit: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', source: checkout }));
    let starts = 0, cleanups = 0, clock = 0;
    const result = await runUpdateThroughRailLedger({ from: checkout, dev: true, restart: true, skipPwaBuild: true }, {
      cliRoot: checkout,
      ledger: { stateRoot: join(root, 'state'), host: 'sim-host', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident() {} },
      checkout: {
        installRoot, stateDir: join(root, 'state'), readinessHosts: [], packageVersion: () => '0.4.2',
        git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? checkout : args.includes('--verify') ? sha : '', stderr: '' }),
        run: (command) => {
          assert.equal(command, 'bash');
          const dir = join(versions, next, 'node_modules', 'elanous');
          mkdirSync(join(dir, 'bin'), { recursive: true });
          mkdirSync(join(dir, 'apps', 'pwa', 'out'), { recursive: true });
          writeFileSync(join(dir, 'bin', 'elanous.mjs'), 'new copy\n');
          writeFileSync(join(dir, 'apps', 'pwa', 'out', 'index.html'), '<html>new</html>');
          rmSync(join(installRoot, 'current'));
          symlinkSync(`versions/${next}`, join(installRoot, 'current'));
          writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.2', versionDir: `versions/${next}`, commit: sha, source: checkout }));
          return { status: 0, stderr: '' };
        },
        railNexusHosted: () => true, restartEdgeRail: async () => { starts++; return true; },
        railProbe: { now: () => clock, sleep: async ms => { clock += ms; }, endpoint: () => undefined, request: async () => { throw Error('offline'); } },
        serverBun: () => ({ outcome: 'unchanged', said: 'unchanged' } as never),
        devCleanup: () => { cleanups++; },
        telegramRunnerInstalled: () => false, alert() {}, notice() {}, kickDocsIndex() {}, kickDoctorUpgrade() {}, compileAhead() {}, compileCli() {},
        suppressTriggerRegistration: true, out: { log() {}, error() {} },
      },
    });
    ctx.recorder.event('rollback', { exitCode: result.exitCode, health: result.health, rolledBackTo: result.rolledBackTo, starts, cleanups });
    assert.equal(result.exitCode, 1);
    assert.equal(result.health, 'rollback-failed');
    assert.equal(result.rolledBackTo, '0.4.1-aaaaaaaaaaaa');
    assert.equal(starts, 2);
    assert.equal(cleanups, 0);
    assert.equal(readlinkSync(join(installRoot, 'current')), 'versions/0.4.1-aaaaaaaaaaaa');
    assert.equal(JSON.parse(readFileSync(join(installRoot, 'install.json'), 'utf8')).versionDir, 'versions/0.4.1-aaaaaaaaaaaa');
    assert.deepEqual(readdirSync(versions).sort(), ['.deleting-interrupted', '0.3.0-111111111111', '0.3.1-222222222222', '0.4.1-aaaaaaaaaaaa', '0.4.2-bbbbbbbbbbbb']);
    for (const name of ['0.3.0-111111111111', '0.3.1-222222222222', '0.4.1-aaaaaaaaaaaa', '.deleting-interrupted']) {
      assert.equal(readFileSync(join(versions, name, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), 'utf8'), `copy:${name}\n`);
    }
    assert.equal(projectRail(readRailRows(join(root, 'state'))).last?.rc, 1);
    return { ok: true };
  },
}];
