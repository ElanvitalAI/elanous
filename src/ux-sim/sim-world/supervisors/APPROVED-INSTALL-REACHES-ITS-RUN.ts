import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPROVED-INSTALL-REACHES-ITS-RUN',
  title: 'An approved named install reaches one run',
  async run(ctx) {
    const file = 'src/ux-sim/sim-world/supervisors/APPROVED-INSTALL-REACHES-ITS-RUN.test.ts';
    const names = 'approved ask in a hold|a named ask without|an approval is resent|a started matching|an open one-host|a superseded approval|a newer requested';
    const run = spawnSync('bun', ['test', file, '-t', names], { encoding: 'utf8', timeout: 180_000 });
    const out = (run.stdout ?? '') + (run.stderr ?? '');
    const pass = Number(/^\s*(\d+) pass$/m.exec(out)?.[1] ?? 0);
    ctx.recorder.event('approved-install-scenes', { status: run.status, pass, output: out.slice(-4000) });
    return run.status === 0 && pass === 7 ? { ok: true } : simWorldFailure(`Expected seven passing scenes.\n${out.slice(-4000)}`);
  },
}];
