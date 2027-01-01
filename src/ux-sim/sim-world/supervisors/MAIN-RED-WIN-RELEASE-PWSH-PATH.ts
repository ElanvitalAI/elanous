import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = join(import.meta.dir, '../../../..');
const build = join(root, 'apps/desktop/build');

// Load both real CommonJS modules with a private Windows process and fake child transports.
function windowsHost(hasPwsh: boolean, calls: string[][], systemRoot = 'E:\\Windows') {
  const process = { platform: 'win32', env: { ProgramFiles: 'D:\\Program Files', SystemRoot: systemRoot, PATH: 'C:\\decoy' } };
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

// Run the shipped electron-builder config in an ordinary Node process. Only the Windows OS and
// PowerShell transports are faked; Node loads every product module through its normal loader.
function releaseEntry(universe: string, hasPwsh: boolean, installer: string) {
  const driver = join(universe, 'release-entry-driver.cjs');
  // ps1-encoding: not-ps1 fixture release-entry-driver.cjs
  writeFileSync(driver, `
Object.defineProperty(process, 'platform', { value: 'win32' });
const child = require('node:child_process');
const calls = [];
child.spawnSync = () => process.argv[3] === 'yes' ? { status: 0, stdout: '7.4.2' } : { status: 1 };
child.execFileSync = (file, args) => {
  calls.push([file, ...args]);
  return args.includes('-Installer')
    ? JSON.stringify({ signature: 'valid', timestamped: true, sha256: 'A'.repeat(64) })
    : JSON.stringify({ dpapi: true, logonType: 'Interactive', next: 'continue' });
};
let error = '';
let hook = false;
try {
  const config = require(process.argv[2]);
  hook = typeof config.afterAllArtifactBuild === 'function';
  if (hook) config.afterAllArtifactBuild({ artifactPaths: [process.argv[4]] });
} catch (e) { error = String(e.message || e); }
console.log('SCENE_RESULT=' + JSON.stringify({ calls, error, hook }));
`);
  const output = execFileSync('node', [driver, join(root, 'apps/desktop/electron-builder.win-signed.cjs'), hasPwsh ? 'yes' : 'no', installer], {
    encoding: 'utf8', env: {
      ...process.env, ProgramFiles: 'D:\\Program Files', SystemRoot: 'E:\\Windows', PATH: process.env.PATH,
      ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
      ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture-account', ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture-profile',
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Fixture Publisher',
    },
  });
  const line = output.split('\n').find(line => line.startsWith('SCENE_RESULT='));
  if (!line) throw new Error('Release entry result missing: expected SCENE_RESULT line, observed ' + JSON.stringify(output));
  return JSON.parse(line.slice('SCENE_RESULT='.length)) as { calls: string[][]; error: string; hook: boolean };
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
      const actual = releaseEntry(ctx.universeRoot, hasPwsh, installer);
      const prefix = [shell, '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
      const preflight = [...prefix, join(build, 'win-sign-logon-preflight.ps1')];
      if (!isDeepStrictEqual(actual.calls[0], preflight)) {
        return simWorldFailure(`C1 release preflight is wrong: expected ${JSON.stringify(preflight)}, observed ${JSON.stringify(actual.calls[0] ?? null)}; error ${JSON.stringify(actual.error)}.`);
      }
      const verify = [...prefix, join(build, 'verify-windows-installer.ps1'), '-Installer', installer, '-Publisher', 'Fixture Publisher'];
      if (!actual.hook || actual.error || !isDeepStrictEqual(actual.calls, [preflight, verify])) {
        return simWorldFailure(`U1 release entry outcome is wrong: expected hook true, no error and ${JSON.stringify([preflight, verify])}; observed ${JSON.stringify(actual)}.`);
      }
      const wrong = releaseEntry(ctx.universeRoot, hasPwsh, join(ctx.universeRoot, 'Fixture-windows-x64-setup.ex_'));
      const expectedError = 'Expected exactly one Windows x64 NSIS installer.';
      if (!wrong.hook || wrong.error !== expectedError || !isDeepStrictEqual(wrong.calls, [preflight])) {
        return simWorldFailure(`E1 release entry accepted a wrong installer: expected hook true, error ${JSON.stringify(expectedError)} and ${JSON.stringify([preflight])}; observed ${JSON.stringify(wrong)}.`);
      }
    }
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
        return simWorldFailure(`Expected Windows signing commands ${JSON.stringify(expected)}; observed ${JSON.stringify(calls)}.`, 'Unexpected Windows signing commands');
      }
      // E1: the closest wrong artifact name must not reach installer verification.
      const wrongInstaller = join(ctx.universeRoot, 'Fixture-windows-x64-setup.ex_');
      const before = calls.length;
      let error = '';
      try { config.afterAllArtifactBuild({ artifactPaths: [wrongInstaller] }); }
      catch (caught) { error = String((caught as { message?: unknown })?.message ?? caught); }
      const expectedError = 'Expected exactly one Windows x64 NSIS installer.';
      if (error !== expectedError || calls.length !== before) {
        return simWorldFailure(`E1 wrong installer: expected error ${JSON.stringify(expectedError)} and ${before} calls; observed error ${JSON.stringify(error)} and ${calls.length} calls.`, 'Wrong installer was not rejected before verification');
      }
    }
    // C1: execute the exact whole test file, not a substitute for its assertions.
    const testFile = 'apps/desktop/scripts/win-release.test.ts';
    const whole = spawnSync(process.execPath, ['test', testFile], { cwd: root, encoding: 'utf8', timeout: 60000 });
    const wholeOutput = `${whole.stdout ?? ''}\n${whole.stderr ?? ''}`;
    if (whole.status !== 0 || !/\b0 fail\b/.test(wholeOutput) || !/\b[1-9]\d* pass\b/.test(wholeOutput)) {
      return simWorldFailure(`C1 expected the complete ${testFile} run to exit 0 with 0 failures and at least one pass; observed exit ${whole.status}.\nOutput: ${wholeOutput}\nError: ${String(whole.error ?? '')}`, 'C1 test suite failed');
    }

    // U1: a second whole run records individual test cases, proving the named case ran.
    const report = join(ctx.universeRoot, 'win-release-junit.xml');
    const universe = spawnSync(process.execPath, ['test', testFile, '--reporter=junit', `--reporter-outfile=${report}`], { cwd: root, encoding: 'utf8', timeout: 60000 });
    let xml = '';
    try { xml = readFileSync(report, 'utf8'); } catch { /* missing report is a failed measurement */ }
    const suite = /<testsuites\b[^>]*\btests="([1-9]\d*)"[^>]*\bfailures="0"[^>]*\bskipped="0"/.test(xml);
    const named = /<testcase name="Windows signing runs both scripts with process-local execution policy"[^>]*\/>/.test(xml);
    if (universe.status !== 0 || !suite || !named) {
      return simWorldFailure(`U1 expected all ${testFile} tests to pass with the Windows signing case executed; observed exit ${universe.status}, suite ${suite}, named case ${named}.\nOutput: ${universe.stdout ?? ''}\n${universe.stderr ?? ''}`, 'U1 complete test run missing or failing');
    }

    // E1: drive the same test with the Windows 5.1 fallback and independently observe both product calls.
    const env = { ...process.env, SystemRoot: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows' };
    const edge = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', 'Windows signing runs both scripts with process-local execution policy'], { cwd: root, env, encoding: 'utf8', timeout: 60000 });
    const edgeOutput = `${edge.stdout ?? ''}\n${edge.stderr ?? ''}`;
    const expectedPath = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const resolver = createRequire(import.meta.url)(join(root, 'src/platform/win-powershell-child.cjs')) as { resolvePowerShell(env: NodeJS.ProcessEnv): { file: string } };
    const testExpected = resolver.resolvePowerShell(env).file;
    const edgeCalls: string[][] = [];
    const edgeConfig = windowsHost(false, edgeCalls, 'C:\\Windows')({
      ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
      ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture-account',
      ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture-profile',
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'Fixture Publisher',
    }, 'win32', undefined, undefined, { publish: { provider: 'generic', url: 'https://fixture.invalid/' } });
    edgeConfig.afterAllArtifactBuild({ artifactPaths: [installer] });
    const actualPaths = edgeCalls.map(call => call[0]);
    if (edge.status !== 0 || !/\b1 pass\b/.test(edgeOutput) || !/\b0 fail\b/.test(edgeOutput) || testExpected !== expectedPath || !isDeepStrictEqual(actualPaths, [testExpected, testExpected])) {
      return simWorldFailure(`E1 expected the signing test to pass with both calls and its expectation at ${JSON.stringify(expectedPath)}; observed exit ${edge.status}, expectation ${JSON.stringify(testExpected)}, calls ${JSON.stringify(actualPaths)}.\nOutput: ${edgeOutput}`, 'E1 Windows fallback path mismatch');
    }
    return { ok: true };
  },
}];
