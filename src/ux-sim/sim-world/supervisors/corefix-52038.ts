import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { runHostKillerPatrol } from '../../../kit/immune/t-killer.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52038', title: 'Quantized process ages retain one incident', engines: ['graph'],
  async run(ctx) {
    const errors: string[] = [];
    for (const part of ['C1', 'E1', 'U1']) {
      const root = join(ctx.universeRoot, part);
      const now = Date.parse('2026-12-22T04:00:00.100Z');
      let calls = 0;
      const patrol = (offset: number, age: number, pid = 4101) => runHostKillerPatrol({
        stateRoot: root, now: new Date(now + offset), by: 'GUARDIAN', host: 'sim-host',
        procs: () => [{ pid, ppid: 1, pgid: pid, ageMs: age, cpu: 99, command: 'bun test synthetic.test.ts' }],
        registry: () => [], kill: (_host, candidates) => { calls++; return { killed: [], skipped: candidates.map(c => c.pid) }; },
      });
      const first = patrol(0, 43_200_000);
      const second = patrol(1_500, 43_201_000);
      const rows = failures(root);
      if (rows.length !== 1 || rows[0]?.count !== 1 || first.decision?.plans.length !== 1 || second.decision?.plans.length !== 1 || calls !== 2) {
        errors.push(`${part}: expected one unresolved incident and two real attempts, observed ${rows.length} incidents, count ${rows[0]?.count}, attempts ${calls}`);
      }
      patrol(2_000, 43_202_000, 4102);
      const distinct = failures(root).length;
      if (distinct !== 2) errors.push(`${part}: expected two incidents for different PIDs, observed ${distinct}`);
      patrol(3_000, 42_000_000);
      const restarted = failures(root).length;
      if (restarted !== 3) errors.push(`${part}: expected three incidents after PID reuse by a newer process, observed ${restarted}`);
      patrol(4_000, 42_001_000);
      const ordinary = failures(root).length;
      if (ordinary !== 3) errors.push(`${part}: expected three incidents after an exact reobservation, observed ${ordinary}`);
    }
    if (errors.length) return simWorldFailure(errors.join('\u2028'));
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 0, costUsd: 0, timeMs: 0 });
    return { ok: true };
  },
}];
