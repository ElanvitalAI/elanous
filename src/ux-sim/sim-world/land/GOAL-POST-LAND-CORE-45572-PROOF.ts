import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-45572-PROOF',
  title: 'Pregate policy warnings reach callers and verified evidence',
  async run(ctx) {
    // Both tests use temporary fixture lanes; no real gate or repository state is changed.
    const root = fileURLToPath(new URL('../../../../', import.meta.url));
    const tests = [
      'seat-state/RES/tools/test_pregate_worker_focused_integration.py',
      'seat-state/RES/tools/test_pregate_keep_focused_raw.py',
    ];
    const result = spawnSync('python3', ['-m', 'unittest', ...tests], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', TMPDIR: ctx.universeRoot },
    });
    ctx.recorder.event('pregate.policy-warning-proof', {
      tests, exit: result.status, error: result.error?.message,
      stdout: result.stdout, stderr: result.stderr,
    });
    return result.status === 0
      ? { ok: true }
      : { ok: false, reason: 'Pregate warning and verified evidence regression failed', diff: `${result.error ?? ''}\n${result.stdout}\n${result.stderr}` };
  },
}];
