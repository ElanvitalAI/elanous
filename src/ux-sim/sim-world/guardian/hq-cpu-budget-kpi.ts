import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { sampleCpuBudget } from '../../../kit/hq-cpu-budget/index.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { readPulseSnapshot } from '../../../guardian-agent/world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-CPU-BUDGET-KPI',
  title: 'CPU deltas, budget handoff, and KPI line',
  async run(ctx) {
    const posts: Array<{ key: string; owner: string }> = [];
    const memory = fileMemory(ctx.universeRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const run = (at: string, time: string) => {
      const now = new Date(at);
      const deps: PulseDeps = {
        stateRoot: ctx.universeRoot, now, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [],
        scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], beat: () => {},
        heavy: () => { throw new Error('no host probe in test universe'); },
        post: (key, owner) => { posts.push({ key, owner }); return posts.length; },
        hqCpuBudget: post => sampleCpuBudget({ stateRoot: ctx.universeRoot, now, post, ps: () => `PID PPID TIME COMMAND\n10 1 ${time} run-launch` }),
      };
      return runResidentPulse(deps);
    };
    run('2026-12-11T00:00:00.000Z', '00:00');
    run('2026-12-11T00:01:00.000Z', '01:10');
    const again = run('2026-12-11T00:02:00.000Z', '02:20');
    const row = readPulseSnapshot(ctx.universeRoot)?.kpi.find(item => item.agent === 'hq-cpu-budget');
    const cards = posts.filter(post => post.key.startsWith('hq-cpu-budget:'));
    writeFileSync(join(ctx.universeRoot, 'config.json'), '{}');
    const cli = await simCli(['--config-dir', ctx.universeRoot, 'loop', 'guardian', 'world'], { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['loop', 'guardian', 'world']] });
    const observed = { line: row?.value.includes('hq_cpu_s_per_h{category="loop_runs"} 4200'), owner: cards[0]?.owner, posts: cards.length, stillBreached: again.kpi.find(item => item.agent === 'hq-cpu-budget')?.ok, cliExit: cli.exitCode, cliLine: cli.stdout.includes('hq_cpu_s_per_h{category="loop_runs"} 4200') };
    const expected = { line: true, owner: 'RUN-DOCTOR', posts: 1, stillBreached: false, cliExit: 0, cliLine: true };
    ctx.recorder.event('cpu-budget-calculation', { observed, expected });
    if (JSON.stringify(observed) !== JSON.stringify(expected)) return { ok: false, reason: 'CPU budget calculation differs', diff: JSON.stringify({ observed, expected }) };
    return { ok: true };
  },
}];
