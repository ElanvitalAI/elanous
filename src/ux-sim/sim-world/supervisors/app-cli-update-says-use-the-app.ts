// APP-CLI-UPDATE-SAYS-USE-THE-APP — eln update on a desktop-app-installed CLI says Update from the app
// Drives the real `eln update` door (runUpdateThroughRailLedger -> runUpdateForInstallation) against fake install roots in ctx.universeRoot.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'APP-CLI-UPDATE-SAYS-USE-THE-APP',
    title: 'eln update on a desktop-app-installed CLI says Update from the app',
    async run(ctx) {
      const root = join(ctx.universeRoot, `app-cli-update-${ctx.engine}-${ctx.seed}`);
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

      const internalWords = ['install.json', '--from', '설치 출처', '릴리스', '체크아웃'];
      const hasInternal = (text: string) => internalWords.some((w) => text.includes(w));

      // C1: Desktop-app-installed CLI (macOS bundled, Windows bundled, WSL setup-kit) answers in plain English: "Update from the app"
      const bundledSources = [
        '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz',
        'C:\\Program Files\\Elanous\\resources\\cli\\elanous.tgz',
        '/mnt/c/Users/staff01/AppData/Local/Elanous/setup-kit/cli/elanous.tgz',
      ];
      for (const [i, src] of bundledSources.entries()) {
        const inst = makeInstalledCli(root, `app-en-${i}`, src);
        const logs: string[] = [];
        let installerCalled = false;
        const res = await runUpdateThroughRailLedger({}, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          checkout: { installRoot: inst.prefix, out: { log: (l) => logs.push(l), error: () => {} }, run: () => { installerCalled = true; return { status: 0, stderr: '' }; } },
          release: { out: { log: (l) => logs.push(l), error: () => {} }, fetchInstaller: async () => { installerCalled = true; return ''; }, run: () => { installerCalled = true; return { status: 0, stderr: '' }; } },
          ledger,
        });
        const joined = logs.join('\n');
        check(`C1[${i}] exitCode=2 & no installer`, res.exitCode === 2 && !installerCalled, { exitCode: 2, installerCalled: false }, { exitCode: res.exitCode, installerCalled });
        check(`C1[${i}] plain English "Update from the app"`, res.reason.includes('Update from the app') && joined.includes('Update from the app') && !hasInternal(joined), 'Update from the app (no internal words)', joined);
      }

      // E1: Korean screen says it in Korean
      for (const [label, env] of [['ELANOUS_LANG=ko', { ELANOUS_LANG: 'ko', NODE_ENV: 'test' }], ['LANG=ko_KR.UTF-8', { LANG: 'ko_KR.UTF-8', NODE_ENV: 'test' }]] as const) {
        const inst = makeInstalledCli(root, `app-ko-${label}`, '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz');
        const logs: string[] = [];
        const res = await runUpdateThroughRailLedger({}, {
          cliRoot: inst.cliRoot,
          env,
          checkout: { installRoot: inst.prefix, out: { log: (l) => logs.push(l), error: () => {} } },
          ledger,
        });
        const joined = logs.join('\n');
        check(`E1[${label}] Korean message`, res.exitCode === 2 && res.reason.includes('앱에서 업데이트하세요') && joined.includes('앱에서 업데이트하세요') && !hasInternal(joined), '앱에서 업데이트하세요 (no internal words)', joined);
      }

      // U1: eln update --version with an install.json whose source is the bundled package still says "Update from the app"
      {
        const inst = makeInstalledCli(root, 'app-version', '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz');
        const logs: string[] = [];
        const res = await runUpdateThroughRailLedger({ version: '0.4.29' }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          checkout: { installRoot: inst.prefix, out: { log: (l) => logs.push(l), error: () => {} } },
          ledger,
        });
        const joined = logs.join('\n');
        check('U1 --version on bundled source', res.exitCode === 2 && res.reason.includes('Update from the app') && joined.includes('Update from the app') && !hasInternal(joined), 'Update from the app', joined);
      }

      // E2: Terminal install (release URL and local checkout) still updates from the terminal
      {
        const relInst = makeInstalledCli(root, 'terminal-release', 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz');
        const relCalls: string[] = [];
        const relRes = await runUpdateThroughRailLedger({ restart: false }, {
          cliRoot: relInst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          release: {
            out: { log: () => {}, error: () => {} },
            fetchInstaller: async (url) => { relCalls.push(url); return 'echo installer'; },
            run: (cmd) => { relCalls.push(cmd); writeFileSync(join(relInst.prefix, 'install.json'), JSON.stringify({ version: '0.4.29' })); return { status: 0, stderr: '' }; },
          },
          ledger,
        });
        check('E2 release terminal install updates', relRes.exitCode === 0 && relRes.installedVersion === '0.4.29' && relCalls.length === 2, { exitCode: 0, installedVersion: '0.4.29', calls: 2 }, { exitCode: relRes.exitCode, installedVersion: relRes.installedVersion, calls: relCalls.length });
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 6, costUsd: 0, timeMs: 1 });
      if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join('\n'));
      return { ok: true };
    },
  },
  {
    id: 'SELF-UPDATE-NAMES-THE-APP-DOOR',
    title: 'eln self-update on a desktop-app install points to the app update menu',
    async run(ctx) {
      const root = join(ctx.universeRoot, `self-update-app-door-${ctx.engine}-${ctx.seed}`);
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
      const expectedKo = 'self-update: 앱에서 업데이트하세요. 이 PC의 Elanous는 데스크톱 앱에서 설치되었으므로 앱의 Elanous › 업데이트 확인… 메뉴를 여세요.';
      const internalWords = /rail|ledger|actor/i;
      const appLines: string[] = [];

      // C1.1: The actual command path prints one complete Korean menu direction from a terminal.
      {
        const inst = makeInstalledCli(root, 'terminal-app', '/Applications/Elanous.app/Contents/Resources/cli/elanous.tgz');
        const logs: string[] = [];
        const result = await runUpdateThroughRailLedger({}, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'ko', NODE_ENV: 'test' },
          checkout: { installRoot: inst.prefix, out: { log: (line) => logs.push(line), error: () => {} } },
          ledger,
        });
        appLines.push(...logs);
        check('C1.1 terminal app one localized menu line', result.exitCode === 2 && logs.length === 1 && logs[0] === expectedKo
          && logs[0]!.includes('업데이트 확인…') && !internalWords.test(logs[0]!), expectedKo, { exitCode: result.exitCode, logs });
      }

      // C1.2: No terminal and no actor still yields exactly the same line, before the HQ rail actor gate.
      {
        const inst = makeInstalledCli(root, 'background-app', 'C:\\Program Files\\Elanous\\resources\\cli\\elanous.tgz');
        const logs: string[] = [];
        const result = await runUpdateThroughRailLedger({}, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'ko', NODE_ENV: 'test' },
          checkout: { installRoot: inst.prefix, out: { log: (line) => logs.push(line), error: () => {} } },
          ledger: { stateRoot: join(root, 'no-terminal-state'), host: 'sim-host', env: {}, terminal: { tty: false, user: null } },
        });
        check('C1.2 non-terminal same single line without rail words', result.exitCode === 2 && logs.length === 1 && logs[0] === appLines[0]
          && !internalWords.test(`${result.reason} ${logs.join(' ')}`), { line: appLines[0], noRailWords: true }, { exitCode: result.exitCode, reason: result.reason, logs });
      }

      // C1.3: A release-sourced install still executes the release installer.
      {
        const inst = makeInstalledCli(root, 'release-install', 'https://github.com/ElanvitalAI/elanous/releases/latest/download/elanous.tgz');
        const calls: string[] = [];
        const result = await runUpdateThroughRailLedger({ restart: false }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          release: {
            out: { log: () => {}, error: () => {} },
            fetchInstaller: async (url) => { calls.push(`fetch:${url}`); return 'echo installer'; },
            run: () => { calls.push('run:release-installer'); writeFileSync(join(inst.prefix, 'install.json'), JSON.stringify({ version: '0.4.29' })); return { status: 0, stderr: '' }; },
          },
          ledger,
        });
        check('C1.3 release install remains on release route', result.exitCode === 0 && result.installedVersion === '0.4.29' && calls.length === 2
          && calls.some((call) => call.startsWith('fetch:')) && calls.includes('run:release-installer'), { exitCode: 0, installerCalls: 2 }, { exitCode: result.exitCode, installedVersion: result.installedVersion, calls });
      }

      // C1.4: A checkout-sourced install still reaches that checkout's install script, never the release downloader.
      {
        const checkoutRoot = join(root, 'checkout-source');
        mkdirSync(join(checkoutRoot, 'scripts'), { recursive: true });
        writeFileSync(join(checkoutRoot, 'scripts', 'install.sh'), '#!/bin/sh\n');
        const inst = makeInstalledCli(root, 'checkout-install', checkoutRoot);
        const checkoutCalls: string[] = [];
        const releaseCalls: string[] = [];
        const result = await runUpdateThroughRailLedger({ restart: false, skipPwaBuild: true }, {
          cliRoot: inst.cliRoot,
          env: { ELANOUS_LANG: 'en', NODE_ENV: 'test' },
          checkout: {
            installRoot: inst.prefix,
            out: { log: () => {}, error: () => {} },
            git: (_cwd, args) => ({ status: 0, stdout: args.includes('--show-toplevel') ? `${checkoutRoot}` : args.includes('HEAD') ? 'abcdef123456abcdef123456abcdef123456abcd' : '', stderr: '' }),
            decide: async () => ({ exitCode: 11, verdict: 'restart' }),
            run: (command, args) => { checkoutCalls.push(`${command} ${args.join(' ')}`); return { status: 0, stderr: '' }; },
            installedVersion: () => '0.4.28',
            pruneVersions: () => ({ removed: [], kept: [] }),
            allowLiveRestart: false,
          },
          release: { fetchInstaller: async (url) => { releaseCalls.push(url); return ''; }, run: () => { releaseCalls.push('run'); return { status: 0, stderr: '' }; } },
          ledger,
        });
        check('C1.4 checkout remains on checkout installer route', result.exitCode === 0 && checkoutCalls.some((call) => call.includes(join(checkoutRoot, 'scripts', 'install.sh')))
          && releaseCalls.length === 0, { exitCode: 0, checkoutInstaller: true, releaseCalls: 0 }, { exitCode: result.exitCode, checkoutCalls, releaseCalls });
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: failures.length === 0 ? 4 : 0, hints: 0, calls: 4, costUsd: 0, timeMs: 1 });
      if (failures.length > 0) return simWorldFailure(failures[0]!, failures.join('; '));
      return { ok: true };
    },
  },
];
