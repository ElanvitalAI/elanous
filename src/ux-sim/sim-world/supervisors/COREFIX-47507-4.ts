import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import * as windowsUv from '../../../platform/windows-uv.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47507-4',
  title: 'Unreadable requirements-python.txt reports unknown count instead of all packages, and unused runPythonCommand export is removed',
  async run(ctx) {
    assert.equal('runPythonCommand' in windowsUv, false, 'unused runPythonCommand export must be removed');

    const home = mkdtempSync(join(tmpdir(), 'corefix-47507-4-'));
    try {
      const root = join(home, 'python');
      const venv = join(root, 'venv');
      const python = join(venv, 'bin', 'python');
      mkdirSync(dirname(python), { recursive: true });
      writeFileSync(python, 'old');
      const out = windowsUv.freezeVenvBeforeReplace({
        venv,
        python,
        env: { LANG: 'en' } as NodeJS.ProcessEnv,
        requirements: join(home, 'missing-requirements-python.txt'),
        run: () => ({ code: 0, stdout: 'requests==2.32.3\npandas==2.2.3\nmy-tool==1.0.0\n' }),
      });
      assert.equal(out.ok, false, 'unreadable requirements must not report ok: true');
      assert.ok(!/extra packages \d+/.test(out.line), `must not report a numeric extra count when requirements cannot be read: ${out.line}`);
      assert.match(out.line, /extra packages unknown \(requirements unreadable: .*\) · list /);
      const logs = readdirSync(root).filter(n => n.startsWith('venv-freeze-')).map(n => join(root, n));
      assert.equal(logs.length, 1);
      const logText = readFileSync(logs[0]!, 'utf8');
      assert.match(logText, /requests==2\.32\.3/);
      assert.match(logText, /# extra \(unknown: requirements unreadable:/);

      ctx.recorder.event('corefix.47507.4', {
        line: out.line.replaceAll(home, '~'),
        removedRunPythonCommand: !('runPythonCommand' in windowsUv),
      });
      return { ok: true };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
}];
