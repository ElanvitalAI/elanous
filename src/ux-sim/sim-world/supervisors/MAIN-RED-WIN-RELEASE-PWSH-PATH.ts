import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = join(import.meta.dir, '../../../..');
const build = join(root, 'apps/desktop/build');

// Load both real CommonJS modules with a private Windows process and fake child transports.
function windowsHost(hasPwsh: boolean, calls: string[][]) {
  const process = { platform: 'win32', env: { ProgramFiles: 'D:\\Program Files', SystemRoot: 'E:\\Windows', PATH: 'C:\\decoy' } };
  const child = {
    spawnSync: () => hasPwsh ? { status: 0, stdout: '7.4.2' } : { status: 1 },
    execFileSync(file: string, args: string[]) {
      calls.push([file, ...args]);
      return args.includes('-Installer')
        ? JSON.stringify({ signature: 'valid', timestamped: true, sha256: 'A'.repeat(64) })
        : '{"dpapi":true,"logonType":"Interactive","next":"continue"}';
    },
  };
  function load(path: string) {
    const local = createRequire(path);
    const mod = { exports: {} };
    runInNewContext(readFileSync(path, 'utf8'), {
      module: mod, __dirname: dirname(path), process, URL, Bun,
      require(id: string) {
        if (id === 'node:child_process') return child;
        if (id === 'yaml') return Bun.YAML;
        if (id.endsWith('/win-powershell-child.cjs')) return load(local.resolve(id));
        return local(id);
      },
    });
    return mod.exports;
  }
  return load(join(build, 'windows-signing.cjs')) as (
    env: Record<string, string>, platform: string, verify: undefined, probe: undefined,
    base: { publish: { provider: string; url: string } },
  ) => { afterAllArtifactBuild(input: { artifactPaths: string[] }): void };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WIN-RELEASE-PWSH-PATH',
  title: 'Windows signing runs both scripts by absolute PowerShell path',
  async run(ctx) {
    const installer = join(ctx.universeRoot, 'Fixture-windows-x64-setup.exe');
    for (const [hasPwsh, shell] of [
      [true, 'D:\\Program Files\\PowerShell\\7\\pwsh.exe'],
      [false, 'E:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'],
    ] as const) {
      const calls: string[][] = [];
      const createConfig = windowsHost(hasPwsh, calls);
      const config = createConfig({
        ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
        ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture-account',
        ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture-profile',
        ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Fixture Publisher',
      }, 'win32', undefined, undefined, { publish: { provider: 'generic', url: 'https://fixture.invalid/' } });
      config.afterAllArtifactBuild({ artifactPaths: [installer] });
      ctx.recorder.event('windows.signing.commands', { hasPwsh, calls });
      const prefix = [shell, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
      const expected = [
        [...prefix, join(build, 'win-sign-logon-preflight.ps1')],
        [...prefix, join(build, 'verify-windows-installer.ps1'), '-Installer', installer, '-Publisher', 'Fixture Publisher'],
      ];
      if (!isDeepStrictEqual(calls, expected)) {
        return simWorldFailure(JSON.stringify({ expected, calls }), 'Unexpected Windows signing commands');
      }
    }
    return { ok: true };
  },
}];
