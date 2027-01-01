import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateForInstallation, runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { updateCommand } from '../../../cli/update-auto.js';
import { readRailRows } from '../../../kit/stage-ledger/rail.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UPDATE-UNKNOWN-LATEST-FU',
  title: 'Unknown latest cannot downgrade; checked release is installed',
  async run(ctx) {
    async function update(name: string, installed: string | null, offered: string | null, explicit?: string) {
      const root = join(ctx.universeRoot, name);
      const cliRoot = join(root, 'versions', 'old', 'node_modules', 'elanous');
      mkdirSync(cliRoot, { recursive: true });
      const source = 'https://example.invalid/releases/latest/download/elanous.tgz';
      writeFileSync(join(root, 'install.json'), JSON.stringify({ ...(installed ? { version: installed } : {}), source }));
      let calls = 0;
      const result = await runUpdateForInstallation({ ...(explicit ? { version: explicit } : {}) }, {
        cliRoot,
        release: {
          serviceHoldDir: join(root, 'config'), os: 'linux',
          fetchLatestVersion: async () => offered,
          fetchInstaller: async () => 'synthetic external installer',
          run: (_command, _args, _cwd, _input, env) => {
            calls++;
            // The fake release server's moving latest is older than the checked release.
            const version = env?.ELANOUS_VERSION || '0.4.20';
            writeFileSync(join(root, 'install.json'), JSON.stringify({ version, source }));
            return { status: 0, stderr: '' };
          },
          out: { log() {}, error() {} }, kickDocsIndex: () => {}, kickDoctorUpgrade: () => {},
        },
      });
      return { rc: result.exitCode, version: JSON.parse(readFileSync(join(root, 'install.json'), 'utf8')).version ?? null, calls };
    }
    const unknown = await update('unknown', '0.4.22', null);
    const checked = await update('checked', '0.4.22', '0.4.23');
    const first = await update('first', null, null);
    const pinned = await update('pinned', '0.4.22', null, '0.4.21');
    // The old unattended unit has no actor environment; it runs self-update --restart --alert.
    const autoRoot = join(ctx.universeRoot, 'legacy-auto');
    const autoCli = join(autoRoot, 'versions', 'old', 'node_modules', 'elanous');
    const source = 'https://example.invalid/releases/latest/download/elanous.tgz';
    mkdirSync(autoCli, { recursive: true });
    writeFileSync(join(autoRoot, 'install.json'), JSON.stringify({ version: '0.4.22', versionDir: 'versions/old', source }));
    const commands: string[] = [];
    const stateRoot = join(autoRoot, 'state');
    const auto = await runUpdateThroughRailLedger({ restart: true, alert: true }, {
      cliRoot: autoCli,
      ledger: { stateRoot, host: 'sim-host', env: {}, terminal: { tty: false, user: null } },
      release: {
        serviceHoldDir: join(autoRoot, 'config'), os: 'linux',
        fetchLatestVersion: async () => '0.4.23',
        fetchInstaller: async () => 'synthetic external installer',
        run: (command, _args, _cwd, _input, env) => {
          commands.push(command);
          if (command === 'bash') writeFileSync(join(autoRoot, 'install.json'), JSON.stringify({ version: env?.ELANOUS_VERSION || '0.4.20', versionDir: 'versions/new', source }));
          return { status: 0, stderr: '' };
        },
        out: { log() {}, error() {} }, kickDocsIndex: () => {}, kickDoctorUpgrade: () => {},
      },
    });
    const autoObserved = { command: updateCommand().slice(-3), rc: auto.exitCode, installed: auto.installedVersion, restarted: auto.restarted,
      disk: JSON.parse(readFileSync(join(autoRoot, 'install.json'), 'utf8')).version, commands,
      actors: readRailRows(stateRoot).map(row => row.actor) };
    ctx.recorder.event('update.results', { unknown, checked, first, pinned, autoObserved });
    if (JSON.stringify(autoObserved) !== JSON.stringify({ command: ['self-update', '--restart', '--alert'], rc: 0, installed: '0.4.23', restarted: true, disk: '0.4.23', commands: ['bash', 'systemctl'], actors: ['AUTO-UPDATE', 'AUTO-UPDATE'] })) return simWorldFailure(JSON.stringify({ autoObserved }), 'legacy automatic update failed');
    if (JSON.stringify(unknown) !== JSON.stringify({ rc: 1, version: '0.4.22', calls: 0 })) return simWorldFailure(JSON.stringify({ unknown }), 'unknown latest changed installation');
    if (JSON.stringify(checked) !== JSON.stringify({ rc: 0, version: '0.4.23', calls: 1 })) return simWorldFailure(JSON.stringify({ checked }), 'checked release not installed');
    if (JSON.stringify(first) !== JSON.stringify({ rc: 0, version: '0.4.20', calls: 1 })) return simWorldFailure(JSON.stringify({ first }), 'first installation blocked');
    if (JSON.stringify(pinned) !== JSON.stringify({ rc: 0, version: '0.4.21', calls: 1 })) return simWorldFailure(JSON.stringify({ pinned }), 'explicit installation blocked');
    return { ok: true };
  },
}];
