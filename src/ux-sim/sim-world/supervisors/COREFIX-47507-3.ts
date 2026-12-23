import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import { applyDoctorFixes, type DoctorFixDeps } from '../../../cli/doctor-fix.js';
import type { SimWorldScenario } from '../types.js';

function runFreezeWithEditable(freezeOutput: string, tag: string) {
  const home = mkdtempSync(join(tmpdir(), `corefix-47507-3-${tag}-`));
  try {
    const root = join(home, '.local', 'share', 'elanous', 'python');
    const python = join(root, 'venv', 'bin', 'python');
    mkdirSync(dirname(python), { recursive: true });
    writeFileSync(python, 'old');
    const fixes: DoctorFixDeps = {
      env: { LANG: 'en' } as NodeJS.ProcessEnv,
      home,
      exists: p => existsSync(p),
      readdir: () => [],
      keyNames: [],
      arch: 'x64',
      runWindowsPython: () => ({ code: 0, stdout: freezeOutput }),
      installManagedPython: () => ({ python: '/managed/python3.12', detail: 'python 3.12 (uv)' }),
      pythonSetup: () => 0,
      recheckPythonEnv: () => 'ok',
      readiness: { platform: 'linux', distro: 'unknown', pythonEnv: { status: 'manual', evidence: 'python 3.6 is older than the minimum 3.9' } },
    };
    const item = applyDoctorFixes(fixes, true, new Set(['python-managed'])).items.find(i => i.id === 'python-managed');
    assert.equal(item?.result, 'fixed', item?.reason);
    const logs = readdirSync(root).filter(n => n.startsWith('venv-freeze-')).map(n => join(root, n));
    assert.equal(logs.length, 1);
    return { reason: item!.reason!.replaceAll(home, '~'), logText: readFileSync(logs[0]!, 'utf8') };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47507-3',
  title: 'pip freeze editable entries are extracted by egg name and unparseable entries report unknown instead of an exact count',
  async run(ctx) {
    const withEgg = runFreezeWithEditable(
      'requests==2.32.3\n-e git+https://github.com/example/tool.git@deadbeef#egg=my-editable-tool\n',
      'egg',
    );
    assert.match(withEgg.reason, /extra packages 1 · list /);
    assert.match(withEgg.logText, /# extra \(1\): my-editable-tool/);

    const unparseable = runFreezeWithEditable(
      'requests==2.32.3\n-e /tmp/local-unresolvable-pkg\n',
      'unparseable',
    );
    assert.ok(!/extra packages \d+/.test(unparseable.reason), `must not report exact count when editable name is unknown: ${unparseable.reason}`);
    assert.match(unparseable.reason, /extra packages unknown \(1 unparsed freeze entry\) · list /);

    ctx.recorder.event('corefix.47507.3', {
      withEgg: withEgg.reason,
      unparseable: unparseable.reason,
    });
    return { ok: true };
  },
}];
