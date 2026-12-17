import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, win32 } from 'node:path';
import { runInNewContext } from 'node:vm';
import type { SimWorldScenario } from '../types.js';

const desktop = join(import.meta.dir, '../../../../apps/desktop');
const desktopRequire = createRequire(join(desktop, 'package.json'));

// Keep platform, environment and process adapters local to the loaded CommonJS file.
function load(file: string, platform: string, adapters: Record<string, unknown>) {
  const module = { exports: {} as any };
  const local = createRequire(file);
  runInNewContext(readFileSync(file, 'utf8'), {
    module, exports: module.exports, __dirname: dirname(file), __filename: file,
    process: { platform, env: {} },
    require: (id: string) => Object.hasOwn(adapters, id) ? adapters[id] : local(id),
    URL, console: { log: () => assert.fail('unexpected config output') },
  }, { filename: file });
  return module.exports;
}

// Use electron-builder's own resolver, escaping and argv construction. Only the
// tool download, filesystem and process boundaries are synthetic.
async function makensis(config: object) {
  desktopRequire('app-builder-lib'); // initialize the packager's circular imports first
  const resolve = (name: string) => desktopRequire.resolve('app-builder-lib/out/' + name + '.js');
  const calls: Array<{ file: string; args: string[] }> = [];
  const util = {
    ...desktopRequire('builder-util'),
    resolveEnvToolsetPath: () => null,
    spawnAndWriteWithOutput(file: string, args: string[]) {
      calls.push({ file, args });
      return { stdout: '', stderr: '' };
    },
  };
  const bundle = () => 'C:\\NSIS';
  const windows = load(resolve('toolsets/windows'), 'win32', {
    path: win32, 'builder-util': util, '../binDownload': { getBinFromUrl: bundle },
    '../util/electronGet': { downloadBuilderToolset: bundle },
  });
  const { NsisTarget } = load(resolve('targets/nsis/NsisTarget'), 'win32', {
    '../../toolsets/windows': windows, 'builder-util': util,
    fs: { open: (_file: string, _mode: string, done: Function) => done(null) },
  });
  await NsisTarget.prototype.executeMakensis.call({
    options: {}, packager: { config, debugLogger: { isEnabled: false } },
  }, { UNINSTALLER_OUT_FILE: 'C:\\a b\\x.exe', LABEL: 'a "b"' },
  { OutFile: '"C:\\a b\\setup.exe"' }, '', { skipSizeVerification: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.file, 'C:\\NSIS\\Bin\\makensis.exe');
  assert.deepEqual(Array.from(calls[0]!.args), [
    '-WX', '-INPUTCHARSET', 'UTF8', '-DUNINSTALLER_OUT_FILE=C:\\a b\\x.exe',
    '-DLABEL=a $\\"b$\\"', '-XOutFile "C:\\a b\\setup.exe"', '-',
  ]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-WIN-SIGNED-HOST-FIX',
  title: 'Direct Windows NSIS arguments and a private signing logon check',
  async run(ctx) {
    const config = join(desktop, 'electron-builder.config.cjs');
    let probes = 0;
    let output = '';
    const child = {
      execFileSync(file: string, args: string[]) {
        probes++;
        // WIN-PS-CHILD-MODULEPATH (#46982): the preflight goes through spawnWindowsPowerShell, which resolves the bare name to a
        // full path (pwsh 7 when probed, else System32 Windows PowerShell 5.1) — the boundary is «a PowerShell executable».
        assert.match(file, /(?:^|[\\/])(?:powershell|pwsh)\.exe$/i);
        assert.equal(args.at(-1), join(desktop, 'build/win-sign-logon-preflight.ps1'));
        if (!output) throw new Error('ENOENT fixture-user fixture-secret fixture.codesigning.azure.net');
        return output;
      },
    };
    const host = (platform: string) => load(config, platform, { 'node:child_process': child });
    assert.equal(host('darwin').toolsets.nsis, '1.2.1');
    const base = host('win32');
    assert.equal('toolsets' in base, false);
    await makensis(base);
    assert.equal(probes, 0);
    const signed = load(join(desktop, 'build/windows-signing.cjs'), 'win32', {
      '../electron-builder.config.cjs': base, 'node:child_process': child,
    });
    const build = () => signed({
      LANG: 'ko', ELANOUS_WINDOWS_SIGNING_ENDPOINT: 'https://fixture.codesigning.azure.net',
      ELANOUS_WINDOWS_SIGNING_ACCOUNT: 'fixture-user', ELANOUS_WINDOWS_SIGNING_PROFILE: 'fixture-secret',
      ELANOUS_WINDOWS_SIGNING_PUBLISHER: 'fixture',
    }, 'win32');
    for (const sample of ['', 'invalid fixture-secret', '{"dpapi":"true"}',
      '{"dpapi":false,"logonType":"Network","next":"fixture-user"}']) {
      output = sample;
      const before: number = probes;
      assert.throws(build, (error: Error) => {
        assert.match(error.message, /DPAPI.*콘솔.*RDP.*예약 작업/);
        assert.match(error.message, sample.includes('Network') ? /noDpapi.*원격 키 로그온/ : /signLogon\.failed/);
        assert.doesNotMatch(error.message, /fixture|codesigning|[\r\n]/);
        return true;
      });
      assert.equal(probes, before + 1);
    }
    output = '{"dpapi":true,"logonType":"Interactive","next":"continue"}';
    const before: number = probes;
    const ready = build();
    assert.equal(probes, before + 1);
    assert.equal(ready.win.forceCodeSigning, true);
    await makensis(ready);
    ctx.recorder.event('desktop.win-sign-logon', { probes, directExe: true, unsignedProbes: 0 });
    return { ok: true };
  },
}];
