import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { isDeepStrictEqual } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReleaseUpdate } from '../../../cli/self-update.js';


async function observe() {
  const prefix = mkdtempSync(join(tmpdir(), 'update-path-'));
  try {
    const packageRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
    mkdirSync(packageRoot, { recursive: true });
    // ps1-encoding: not-ps1 install metadata JSON fixture
    writeFileSync(join(prefix, 'install.json'), '{"version":"0.4.17"}');
    const script = readFileSync(new URL('../../../../scripts/install.ps1', import.meta.url), 'utf8');
    let calls = 0;
    const exe = 'C:\\Tools\\pwsh.exe';
    const update = (existsSync: (path: string) => boolean, omitYes = false) => runReleaseUpdate({}, {
      os: 'win32', packageRoot, fetchInstaller: async () => script,
      shell: { env: { NODE_ENV: 'test', Path: 'C:\\Tools', PATH: 'C:\\Other' }, existsSync },
      out: { log() {}, error() {} },
      run(command, args, cwd, _input, env) {
        calls++;
        assert.equal(cwd, prefix);
        assert.deepEqual(Object.keys(env!).filter(k => /^path$/i.test(k)), ['PATH']);
        assert.deepEqual(env!.PATH!.split(';').slice(1), ['C:\\Tools', 'C:\\Other']);
        const file = args[6]!;
        assert.match(file, /[\\/]install\.ps1$/);
        assert.equal(readFileSync(file, 'utf8'), '\uFEFF' + script);
        const argv = omitYes ? args.filter(arg => arg !== '--yes') : args;
        if (!isDeepStrictEqual([command, ...argv], [exe, '-NoLogo', '-NoProfile', '-NonInteractive',
          '-ExecutionPolicy', 'Bypass', '-File', file, '--yes', '-Prefix', prefix, '-NoModifyPath'])) {
          return { status: 2, stderr: 'unexpected installer argv' };
        }
        return { status: 1, stderr: 'fixture stop' };
      },
    });
    const missing = await update(() => false);
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.reason, 'needs-user-shell: PowerShell 7 → winget install --id Microsoft.PowerShell --source winget --scope user --accept-package-agreements --accept-source-agreements');
    assert.equal(calls, 0);
    const normal = await update(path => path === exe);
    assert.equal(normal.exitCode, 1);
    assert.equal(normal.reason, '설치 실패: fixture stop');
    assert.equal(calls, 1);
    const omitted = await update(path => path === exe, true);
    assert.equal(omitted.reason, '설치 실패: unexpected installer argv');
    assert.equal(calls, 2);
    return { calls, missing: 'needs-user-shell', remaining: '--yes', omitted: omitted.reason };
  } finally { rmSync(prefix, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-NATIVE-EDGES-1215-UPDATE',
  title: 'Windows installer receives one ordered PATH, handles --yes and reports missing PowerShell',
  async run(ctx) {
    ctx.recorder.event('windows.update', await observe());
    return { ok: true };
  },
}];
