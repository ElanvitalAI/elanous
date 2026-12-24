// GATE-KNOWS-TODAYS-MAIN — a gate on a spot reads main from a copy on its own disk. That main is today's before a check starts, or no check starts.
// Real: `send_head` of pregate.py and five git repositories, in its unit tests. Synthetic: the ssh hop.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const TEST = 'test_pregate_send_head.py', tools = fileURLToPath(new URL('../../../../seat-state/RES/tools/', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-KNOWS-TODAYS-MAIN',
  title: 'A gate on a spot checks a pull request against the main of now',
  async run(ctx) {
    const r = spawnSync('python3', ['-B', TEST], { cwd: tools, encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', TMPDIR: ctx.universeRoot } });
    const ran = Number(/^Ran (\d+) tests/m.exec(r.stderr)?.[1] ?? 0);
    ctx.recorder.event('gate.main-of-now', { ran, exit: r.status });
    return r.status === 0 && ran >= 10 ? { ok: true } : { ok: false, reason: 'the main of the gate is not the main of now', diff: `${ran} tests\n${r.error ?? ''}${r.stderr}`.slice(-1500) };
  },
}];
