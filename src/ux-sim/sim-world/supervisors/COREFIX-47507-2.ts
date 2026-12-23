import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { applyDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import { freezeVenvBeforeReplace } from '../../../platform/windows-uv.js';
import type { SimWorldScenario } from '../types.js';

function linuxPolicyReadError() {
  const home = mkdtempSync(join(tmpdir(), 'corefix-47507-2-linux-'));
  try {
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const python = join(root, 'venv', 'bin', 'python');
    mkdirSync(dirname(python), { recursive: true });
    writeFileSync(python, 'old');
    let setup = false;
    const fixes: DoctorFixDeps = {
      env: { LANG: 'en' } as NodeJS.ProcessEnv,
      home,
      exists: p => existsSync(p),
      readdir: () => [],
      keyNames: [],
      readFile: p => {
        if (p.endsWith('desktop-win-native-fallback.yaml')) throw new Error('ENOENT: policy missing');
        return readFileSync(p, 'utf8');
      },
      arch: 'x64',
      runWindowsPython: () => ({ code: 0, stdout: 'requests==2.32.3\n' }),
      installManagedPython: () => ({ python: '/managed/python3.12', detail: 'python 3.12 (uv)' }),
      pythonSetup: () => { setup = true; return 0; },
      recheckPythonEnv: () => 'ok',
      readiness: { platform: 'linux', distro: 'unknown', pythonEnv: { status: 'manual', evidence: 'python 3.6 is older than the minimum 3.9' } },
    };
    const item = applyDoctorFixes(fixes, true, new Set(['python-managed'])).items.find(i => i.id === 'python-managed');
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.ok(setup, 'python setup must continue when policy read fails');
    assert.match(item!.reason!, /freeze failed · policy: ENOENT: policy missing · list /);
    const logs = readdirSync(root).filter(n => n.startsWith('venv-freeze-')).map(n => join(root, n));
    assert.equal(logs.length, 1);
    return item!.reason!.replaceAll(home, '~');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function invalidPolicyYamlAndMissingKey() {
  const home = mkdtempSync(join(tmpdir(), 'corefix-47507-2-yaml-'));
  try {
    const venv = join(home, 'venv');
    mkdirSync(venv, { recursive: true });
    const badYaml = freezeVenvBeforeReplace({
      venv,
      python: join(venv, 'bin', 'python'),
      env: { LANG: 'en' } as NodeJS.ProcessEnv,
      readPolicy: () => 'desktop_win_native_fallback: [broken',
      run: () => ({ code: 0, stdout: '' }),
    });
    assert.equal(badYaml.ok, false);
    assert.match(badYaml.line, /^freeze failed · policy: .* · list /);

    const missingKey = freezeVenvBeforeReplace({
      venv,
      python: join(venv, 'bin', 'python'),
      env: { LANG: 'ko' } as NodeJS.ProcessEnv,
      now: new Date('2026-12-23T01:02:03Z'),
      readPolicy: () => 'desktop_win_native_fallback: {}',
      run: () => ({ code: 0, stdout: '' }),
    });
    assert.equal(missingKey.ok, false);
    assert.match(missingKey.line, /^freeze 실패 · policy: missing venv_freeze policy · 기록 /);
    return { badYaml: badYaml.line.replaceAll(home, '~'), missingKey: missingKey.line.replaceAll(home, '~') };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47507-2',
  title: 'freezeVenvBeforeReplace stays fail-open when policy read or YAML parse fails',
  async run(ctx) {
    ctx.recorder.event('corefix.47507.2', {
      linuxPolicyReadError: linuxPolicyReadError(),
      ...invalidPolicyYamlAndMissingKey(),
    });
    return { ok: true };
  },
}];
