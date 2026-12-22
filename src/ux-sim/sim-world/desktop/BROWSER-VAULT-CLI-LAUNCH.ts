// BROWSER-VAULT-CLI-LAUNCH — the app can start the installed CLI that reads a saved sign-in, on every body.
// 12-22 on a real Windows 11 PC: the sign-in was in the vault, but the app started a bare «elanous». Windows only has elanous.cmd,
// which Node does not start, so the saved sign-in was never offered. An app opened from the Mac Dock has no such PATH entry either.
// 🔗 내부 문서 `BROWSER-COEVOLUTION` §(b)
import { elanousCliLaunch, type CliLaunchDeps } from '../../../../apps/desktop/src/browser-site-credentials.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const BUN = 'C:\\Users\\kim\\AppData\\Local\\Elanous\\runtime\\bun\\1.4.2\\bun.exe';
const LOCAL = 'C:\\Users\\kim\\AppData\\Local';
const SHIM = `@echo off\r\nrem elanous-wrapper\r\n"${BUN}" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n`;
const ENTRY = `${LOCAL}\\elanous\\current\\node_modules\\elanous\\bin\\elanous.mjs`;
const DOCK_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

/** What Node starts without a shell: a full path to a real program, never a bare name off PATH and never a .cmd. */
const nodeStarts = (file: string): boolean => /^(?:\/|[A-Z]:\\)/.test(file) && !/\.(?:cmd|bat)$/i.test(file);

const bodies: { name: string; deps: CliLaunchDeps; expected: { file: string; args: string[] } }[] = [
  { name: 'windows', deps: { platform: 'win32', env: { LOCALAPPDATA: LOCAL }, home: 'C:\\Users\\kim', readFile: () => SHIM },
    expected: { file: BUN, args: [ENTRY] } },
  { name: 'mac-dock', deps: { platform: 'darwin', env: { PATH: DOCK_PATH }, home: '/Users/kim', isExecutable: p => p === '/Users/kim/.local/bin/elanous' },
    expected: { file: '/Users/kim/.local/bin/elanous', args: [] } },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-VAULT-CLI-LAUNCH',
  title: 'The app starts the installed CLI for a saved sign-in on Windows and from the Mac Dock',
  async run(ctx) {
    for (const { name, deps, expected } of bodies) {
      const launch = elanousCliLaunch(deps);
      ctx.recorder.event('browser.vault-cli', { body: name, ...launch });
      if (!nodeStarts(launch.file)) return simWorldFailure(`${name}: ${launch.file}`, 'The app asks for a program Node cannot start');
      if (JSON.stringify(launch) !== JSON.stringify(expected)) return simWorldFailure(JSON.stringify(launch), `${name}: another program is started`);
    }
    for (const deps of [{ ...bodies[0]!.deps, readFile: () => '@echo off' }, { ...bodies[1]!.deps, isExecutable: () => false }]) {
      let started = true;
      try { elanousCliLaunch(deps); } catch { started = false; }
      if (started) return simWorldFailure(String(deps.platform), 'A missing CLI is started anyway');
    }
    return { ok: true };
  },
}];
