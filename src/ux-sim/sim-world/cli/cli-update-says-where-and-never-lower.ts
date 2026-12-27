// CLI-UPDATE-SAYS-WHERE-AND-NEVER-LOWER — App-installed CLI points to app update menu and web-source update never lowers implicitly
// Drives the real `eln update` door (runUpdateThroughRailLedger -> runUpdateForInstallation -> runReleaseUpdateCore) against fake install roots in ctx.universeRoot.
import { lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateThroughRailLedger } from '../../../cli/self-update.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeInstalledCli(root: string, name: string, source: string, version = '0.4.28'): { prefix: string; cliRoot: string } {
  const prefix = join(root, name);
  const versionName = `${version}-abcdef123456`;
  const cliRoot = join(prefix, 'versions', versionName, 'node_modules', 'elanous');
  mkdirSync(cliRoot, { recursive: true });
  symlinkSync(join('versions', versionName), join(prefix, 'current'), 'dir');
  writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version, versionDir: `versions/${versionName}`, source }));
  return { prefix, cliRoot };
}

function snapshotTree(dir: string, rel = ''): string[] {
  const entries = readdirSync(join(dir, rel)).sort();
  const out: string[] = [];
  for (const name of entries) {
    const sub = rel ? `${rel}/${name}` : name;
    const full = join(dir, sub);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      out.push(`L:${sub}->${readlinkSync(full)}`);
    } else if (st.isDirectory()) {
      out.push(`D:${sub}`);
      out.push(...snapshotTree(dir, sub));
    } else {
      out.push(`F:${sub}:${readFileSync(full, 'utf8')}`);
    }
  }
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CLI-UPDATE-SAYS-WHERE-AND-NEVER-LOWER',
    title: 'App-installed CLI points to app update menu and web-source update never lowers implicitly',
    async run(ctx) {
      const root = join(ctx.universeRoot, `cli-update-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const failures: string[] = [];
      const check = (part: string, ok: boolean, expected: unknown, observed: unknown) => {
        if (!ok) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      const ledger = {
        stateRoot: join(root, 'state'),
        host: 'sim-host',
        env: { ELANOUS_ACTOR: 'human:simuser', ELANOUS_WHY: 'sim' },
        terminal: { tty: true, user: 'simuser' },
      };

      // C1 + U1: App-installed CLI (macOS and Windows bundled sources, en and ko) says in one line to update via the app's real menu, without reinstall wording, and changes 0 files.
      const appCases = [
        { name: 'app-mac-en', src: '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz', lang: 'en', menu: 'Elanous › Check for Updates…' },
        { name: 'app-win-en', src: 'C:\\Program Files\\Elanous\\resources\\cli\\elanous.tgz', lang: 'en', menu: 'Elanous › Check for Updates…' },
        { name: 'app-mac-ko', src: '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz', lang: 'ko', menu: 'Elanous › 업데이트 확인…' },
        { name: 'app-win-ko', src: 'C:\\Program Files\\Elanous\\resources\\cli\\elanous.tgz', lang: 'ko', menu: 'Elanous › 업데이트 확인…' },
      ] as const;

      for (const tc of appCases) {
        const inst = makeInstalledCli(root, tc.name, tc.src, '0.4.28');
        const before = snapshotTree(inst.prefix);
        const logs: string[] = [];
        let installerCalled = false;
        const res = await runUpdateThroughRailLedger({}, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: tc.lang, NODE_ENV: 'test' },
          checkout: { installRoot: inst.prefix, out: { log: (l) => logs.push(l), error: () => {} }, run: () => { installerCalled = true; return { status: 0, stderr: '' }; } },
          release: { out: { log: (l) => logs.push(l), error: () => {} }, fetchInstaller: async () => { installerCalled = true; return ''; }, run: () => { installerCalled = true; return { status: 0, stderr: '' }; } },
          ledger,
        });
        const after = snapshotTree(inst.prefix);
        const joined = logs.join('\n');
        const oneLine = !res.reason.includes('\n') && logs.length === 1;
        const noReinstall = !/reinstall|재설치/i.test(res.reason) && !/reinstall|재설치/i.test(joined);
        check(`C1[${tc.name}] exitCode=2 & no installer`, res.exitCode === 2 && !installerCalled, { exitCode: 2, installerCalled: false }, { exitCode: res.exitCode, installerCalled });
        check(`C1[${tc.name}] one-line menu guidance (${tc.menu})`, oneLine && res.reason.includes(tc.menu) && joined.includes(tc.menu) && noReinstall, tc.menu, res.reason);
        check(`U1[${tc.name}] 0 files changed`, JSON.stringify(before) === JSON.stringify(after), before, after);
      }

      // C2 + U1: Web-source implicit downgrade (0.4.28 installed, 0.4.27 offered, no --version) refuses, shows both versions, and changes 0 files.
      for (const lang of ['en', 'ko'] as const) {
        const inst = makeInstalledCli(root, `web-downgrade-${lang}`, 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz', '0.4.28');
        const before = snapshotTree(inst.prefix);
        const logs: string[] = [];
        let installerCalled = false;
        const res = await runUpdateThroughRailLedger({ restart: false }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: lang, NODE_ENV: 'test' },
          release: {
            os: 'darwin',
            out: { log: (l) => logs.push(l), error: () => {} },
            fetchLatestVersion: async () => '0.4.27',
            fetchInstaller: async () => { installerCalled = true; return 'echo installer'; },
            run: () => { installerCalled = true; return { status: 0, stderr: '' }; },
          },
          ledger,
        });
        const after = snapshotTree(inst.prefix);
        const joined = logs.join('\n');
        check(`C2[${lang}] exitCode=2 & no installer`, res.exitCode === 2 && !installerCalled, { exitCode: 2, installerCalled: false }, { exitCode: res.exitCode, installerCalled });
        check(`C2[${lang}] shows both versions (0.4.28 & 0.4.27)`, res.reason.includes('0.4.28') && res.reason.includes('0.4.27') && joined.includes('0.4.28') && joined.includes('0.4.27'), '0.4.28 and 0.4.27', res.reason);
        check(`U1[web-downgrade-${lang}] 0 files changed`, JSON.stringify(before) === JSON.stringify(after), before, after);
      }

      // E1: Web-source upgrade (0.4.28 installed, 0.4.29 offered, no --version) updates as today.
      {
        const inst = makeInstalledCli(root, 'web-upgrade', 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz', '0.4.28');
        let installerCalled = false;
        const res = await runUpdateThroughRailLedger({ restart: false }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          release: {
            os: 'darwin',
            out: { log: () => {}, error: () => {} },
            fetchLatestVersion: async () => '0.4.29',
            fetchInstaller: async () => 'echo installer',
            run: () => {
              installerCalled = true;
              writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ version: '0.4.29', versionDir: 'versions/0.4.29-abcdef123456', source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz' }));
              return { status: 0, stderr: '' };
            },
          },
          ledger,
        });
        check('E1 web upgrade succeeds', res.exitCode === 0 && res.installedVersion === '0.4.29' && installerCalled, { exitCode: 0, installedVersion: '0.4.29', installerCalled: true }, { exitCode: res.exitCode, installedVersion: res.installedVersion, installerCalled });
      }

      // E2: Explicit --version downgrade (0.4.28 installed, --version 0.4.25) is honored as today and passes --allow-downgrade.
      {
        const inst = makeInstalledCli(root, 'web-explicit-downgrade', 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz', '0.4.28');
        let installerCalled = false;
        let sawAllowDowngrade = false;
        const res = await runUpdateThroughRailLedger({ version: '0.4.25', restart: false }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          release: {
            os: 'darwin',
            out: { log: () => {}, error: () => {} },
            fetchInstaller: async () => 'echo installer',
            run: (_cmd, args) => {
              installerCalled = true;
              sawAllowDowngrade = args.includes('--allow-downgrade');
              writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ version: '0.4.25', versionDir: 'versions/0.4.25-abcdef123456', source: 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz' }));
              return { status: 0, stderr: '' };
            },
          },
          ledger,
        });
        check('E2 explicit --version downgrade succeeds', res.exitCode === 0 && res.installedVersion === '0.4.25' && installerCalled && sawAllowDowngrade, { exitCode: 0, installedVersion: '0.4.25', installerCalled: true, sawAllowDowngrade: true }, { exitCode: res.exitCode, installedVersion: res.installedVersion, installerCalled, sawAllowDowngrade });
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 8, costUsd: 0, timeMs: 1 });
      if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join('\n'));
      return { ok: true };
    },
  },
];
