import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { applyDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import type { SimWorldScenario } from '../types.js';

function runLinuxMissingOrBrokenPython(mode: 'missing' | 'broken-symlink') {
  const home = mkdtempSync(join(tmpdir(), `corefix-47507-1-${mode}-`));
  try {
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const venv = join(root, 'venv');
    const bin = join(venv, 'bin');
    mkdirSync(bin, { recursive: true });
    if (mode === 'broken-symlink') {
      symlinkSync('/nonexistent/python3-target', join(bin, 'python'));
    }
    let setup = false;
    const fixes: DoctorFixDeps = {
      env: { LANG: 'en' } as NodeJS.ProcessEnv,
      home,
      exists: p => existsSync(p),
      readdir: () => [],
      keyNames: [],
      arch: 'x64',
      runWindowsPython: () => ({ code: 0, stdout: '' }),
      installManagedPython: () => ({ python: '/managed/python3.12', detail: 'python 3.12 (uv)' }),
      pythonSetup: () => { setup = true; return 0; },
      recheckPythonEnv: () => 'ok',
      readiness: { platform: 'linux', distro: 'unknown', pythonEnv: { status: 'manual', evidence: 'python 3.6 is older than the minimum 3.9' } },
    };
    const item = applyDoctorFixes(fixes, true, new Set(['python-managed'])).items.find(i => i.id === 'python-managed');
    assert.equal(item?.result, 'fixed', item?.reason);
    assert.ok(setup, 'python setup must still run');
    assert.match(item!.reason!, /freeze failed · .*not runnable · list /, `expected freeze failure reason for ${mode}, got: ${item?.reason}`);
    const logs = readdirSync(root).filter(n => n.startsWith('venv-freeze-')).map(n => join(root, n));
    assert.equal(logs.length, 1, 'freeze failure log must be written');
    assert.match(readFileSync(logs[0]!, 'utf8'), /# freeze failed · .*not runnable/);
    return item!.reason!.replaceAll(home, '~');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47507-1',
  title: 'Linux doctor --fix records freeze failure when existing venv has missing or broken bin/python',
  async run(ctx) {
    ctx.recorder.event('corefix.47507.1', {
      missingPython: runLinuxMissingOrBrokenPython('missing'),
      brokenSymlink: runLinuxMissingOrBrokenPython('broken-symlink'),
    });
    return { ok: true };
  },
}];
