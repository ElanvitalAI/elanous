import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateThroughRailLedger, type SelfUpdateDeps } from '../../../cli/self-update.js';
import { projectRail, readRailRows } from '../../../kit/stage-ledger/rail.js';
import type { SimWorldScenario } from '../types.js';

const sha = 'abcdef123456abcdef123456abcdef123456abcd';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RAIL-NEXUS-RESTART-DECOUPLE',
  title: 'Rail restarts installed services after checkout build failure',
  async run(ctx) {
    for (const mode of ['match', 'stale', 'unknown', 'missing'] as const) {
      const base = join(ctx.universeRoot, mode);
      const root = join(base, 'install');
      const checkout = join(base, 'checkout');
      const previous = join(root, 'versions/0.2.15-aaaaaaaaaaaa');
      mkdirSync(join(checkout, 'scripts'), { recursive: true });
      writeFileSync(join(checkout, 'scripts/install.sh'), '# fixture installer\n');
      mkdirSync(join(previous, 'node_modules/elanous/bin'), { recursive: true });
      writeFileSync(join(previous, 'node_modules/elanous/bin/elanous.mjs'), '// old');
      symlinkSync('versions/0.2.15-aaaaaaaaaaaa', join(root, 'current'), 'dir');
      writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.2.15', versionDir: 'versions/0.2.15-aaaaaaaaaaaa', source: checkout, installedAt: '2026-10-01T00:00:00.000Z', commit: 'aaaaaaaaaaaa' }));
      if (mode !== 'missing') {
        mkdirSync(join(previous, 'node_modules/elanous/apps/pwa/out'), { recursive: true });
        writeFileSync(join(previous, 'node_modules/elanous/apps/pwa/out/index.html'), '<html>previous</html>');
      }
      const calls: string[] = [];
      const incidents: string[] = [];
      let now = 0;
      let restarts = 0;
      let buildStatus: number | undefined;
      const restartObservations: Array<{ installedOut: boolean; buildStatus: number | undefined }> = [];
      const deps: SelfUpdateDeps = {
        cliRoot: checkout, installRoot: root, packageVersion: () => '0.2.16-dev.0', os: 'linux',
        allowLiveRestart: true, railNexusHosted: () => true, telegramRunnerInstalled: () => true,
        serverBun: () => ({ outcome: 'kept', said: 'isolated server bun', undo: () => true }),
        compileCli() {}, suppressTriggerRegistration: true, kickDocsIndex() {}, notice() {},
        git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkout}\n` : args.includes('--verify') ? `${sha}\n` : '', stderr: '' }),
        decide: async () => ({ exitCode: 11, verdict: 'restart' }),
        installedVersion: () => '0.2.15-aaaaaaaaaaaa',
        pruneVersions: () => ({ removed: [], kept: [] }),
        verifyRestart: async commit => ({ ok: true, daemonSha: commit }),
        alert() {}, out: { log() {}, error() {} },
        railProbe: { now: () => now, sleep: async ms => { now += ms; }, endpoint: () => 'http://host-a/v1/health',
          request: async () => Response.json({ ok: true, daemonSha: 'abcdef123', nexusVersion: mode === 'stale' ? '0.2.15' : mode === 'unknown' ? 'unknown' : '0.2.16-dev.0' }) },
        run: (cmd, args) => {
          calls.push([cmd, ...args].join(' '));
          if (cmd === 'systemctl' && args.join(' ') === '--user restart elanous-nexus') {
            restarts++;
            let installedOut = false;
            try { installedOut = readFileSync(join(root, 'current/node_modules/elanous/apps/pwa/out/index.html'), 'utf8') === '<html>previous</html>'; } catch { /* no installed export */ }
            restartObservations.push({ installedOut, buildStatus });
          }
          if (cmd === 'bun' && args[1] === 'nexus' && args[2] === 'build') { buildStatus = 1; return { status: buildStatus, stderr: 'fixture build failed' }; }
          if (cmd === 'bash') {
            const name = '0.2.16-dev.0-abcdef123456';
            mkdirSync(join(root, 'versions', name, 'node_modules/elanous/bin'), { recursive: true });
            writeFileSync(join(root, 'versions', name, 'node_modules/elanous/bin/elanous.mjs'), '// new');
            unlinkSync(join(root, 'current'));
            symlinkSync(`versions/${name}`, join(root, 'current'), 'dir');
            writeFileSync(join(root, 'install.json'), JSON.stringify({ version: '0.2.16-dev.0', versionDir: `versions/${name}`, source: checkout, installedAt: '2026-10-06T00:00:00.000Z', commit: 'abcdef123456' }));
          }
          return { status: 0, stderr: '' };
        },
      };
      const result = await runUpdateThroughRailLedger({ dev: true, restart: true, from: checkout }, {
        cliRoot: checkout, checkout: deps,
        ledger: { stateRoot: root, host: 'host-a', env: { ELANOUS_ACTOR: 'OP' }, terminal: { tty: false, user: null }, incident: row => incidents.push(row.key) },
      });
      const row = projectRail(readRailRows(root)).last;
      const build = calls.indexOf('bun bin/elanous.mjs nexus build');
      const telegramRestarts = calls.filter(c => c === 'systemctl --user restart elanous-telegram.service').length;
      if (mode === 'missing') {
        // Observe the actual service-manager calls, not just the install failure result.
        assert.ok(buildStatus === 1 && restarts === 0 && telegramRestarts === 0 && incidents.length === 1,
          `E2 expected failed build status 1, 0 nexus restarts, 0 telegram restarts and 1 incident; observed status ${buildStatus ?? 'unobserved'}, nexus ${restarts}, telegram ${telegramRestarts} and ${incidents.length} incidents.`);
      }
      if (mode === 'match') {
        // The exported rail door must produce both service calls and a persisted receipt.
        assert.ok(buildStatus === 1 && restartObservations[0]?.installedOut === true && restarts === 1 && telegramRestarts === 1 && result.restarted === true && row?.rc === 0,
          `U1 expected failed build status 1, installed output, 1 nexus restart, 1 telegram restart, restarted=true and rail rc=0; observed status ${buildStatus ?? 'unobserved'}, output ${restartObservations[0]?.installedOut ?? false}, nexus ${restarts}, telegram ${telegramRestarts}, restarted=${result.restarted}, rail rc=${row?.rc ?? 'missing'}.`);
      }
      assert.ok(build >= 0, 'checkout rebuild was attempted and failed');
      if (mode === 'match') {
        // U1 observes the installed export at the real rail door's restart, not just fixture setup.
        const observed = JSON.stringify({ restarts, restartObservations, restarted: result.restarted, railRow: !!row });
        const expected = JSON.stringify({ restarts: 1, restartObservations: [{ installedOut: true, buildStatus: 1 }], restarted: true, railRow: true });
        assert.equal(observed, expected, `U1 expected one real rail restart with the installed output after build status 1, but observed ${restarts} restarts, installed output ${restartObservations[0]?.installedOut ?? false}, build status ${restartObservations[0]?.buildStatus ?? 'unobserved'}, result restarted ${result.restarted}, and rail row ${!!row}.`);
      }
      if (mode !== 'missing') {
        const telegram = calls.filter(c => c === 'systemctl --user restart elanous-telegram.service').length;
        const observed = JSON.stringify({ buildStatus, installedOut: restartObservations[0]?.installedOut, nexus: restarts, telegram });
        const expected = JSON.stringify({ buildStatus: 1, installedOut: true, nexus: 1, telegram: 1 });
        assert.equal(observed, expected, `C1 ${mode} expected build status 1, installed output, and one restart each for nexus and telegram, but observed build status ${buildStatus ?? 'unobserved'}, installed output ${restartObservations[0]?.installedOut ?? false}, nexus ${restarts}, and telegram ${telegram}.`);
      }
      if (mode === 'match') {
        const versionsMatch = row?.detail?.includes('installed=0.2.16-dev.0 nexus=0.2.16-dev.0') ?? false;
        const observed = JSON.stringify({ buildStatus, installedOut: restartObservations[0]?.installedOut, nexus: restarts, versionsMatch });
        const expected = JSON.stringify({ buildStatus: 1, installedOut: true, nexus: 1, versionsMatch: true });
        assert.equal(observed, expected, `E1 expected build status 1, installed output, one nexus restart, and matching versions, but observed build status ${buildStatus ?? 'unobserved'}, installed output ${restartObservations[0]?.installedOut ?? false}, nexus ${restarts}, and matching versions ${versionsMatch}.`);
      }
      if (mode === 'missing') {
        assert.equal(restarts, 0, `E2 expected 0 nexus restarts with no installed output, but observed ${restarts}.`);
        assert.equal(incidents.length, 1, `E2 expected 1 incident with no installed output, but observed ${incidents.length}.`);
        assert.equal(result.exitCode, 1);
        assert.equal(restarts, 0);
        assert.equal(calls.filter(c => c === 'systemctl --user restart elanous-telegram.service').length, 0);
        assert.deepEqual(incidents, [`rail-pwa-missing:host-a:${sha}`]);
      } else {
        assert.ok(calls.findIndex(c => c.startsWith('bash ')) > build, 'install follows failed build');
        assert.equal(restarts, 1);
        assert.equal(calls.filter(c => c === 'systemctl --user restart elanous-telegram.service').length, 1);
        assert.equal(readFileSync(join(root, 'current/node_modules/elanous/apps/pwa/out/index.html'), 'utf8'), '<html>previous</html>');
        if (mode === 'match') {
          assert.equal(result.exitCode, 0);
          assert.equal(row?.rc, 0);
          assert.ok(row?.detail?.includes('installed=0.2.16-dev.0 nexus=0.2.16-dev.0'));
          assert.deepEqual(incidents, []);
        } else {
          assert.equal(result.exitCode, 1);
          assert.equal(row?.rc, 1);
          assert.ok(row?.detail?.includes(mode === 'stale' ? 'installed=0.2.16-dev.0 nexus=0.2.15' : 'installed=0.2.16-dev.0 nexus=unknown'));
          assert.deepEqual(incidents, [`rail-service-stale:host-a:${sha}`]);
        }
      }
      ctx.recorder.event('rail.scenario', { mode, rc: result.exitCode, restarts, incidents });
    }
    return { ok: true };
  },
}];
