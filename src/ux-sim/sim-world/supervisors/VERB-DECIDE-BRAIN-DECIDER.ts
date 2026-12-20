import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-DECIDE-BRAIN-DECIDER',
  title: 'Real decide graph and production registry call the brain provider and fail closed',
  async run({ universeRoot, recorder }) {
    const fixture = join(process.cwd(), 'src/ux-sim/sim-world/supervisors/VERB-DECIDE-BRAIN-DECIDER.fixture.ts');
    const observed: Record<string, any> = {};
    for (const mode of ['good', 'offline', 'invalid', 'offmenu']) {
      const stdout = execFileSync(process.execPath, [fixture, mode, join(universeRoot, mode)], { cwd: process.cwd(), encoding: 'utf8', timeout: 30000 });
      observed[mode] = JSON.parse(stdout.trim().split('\n').at(-1)!);
    }
    const g = observed.good;
    const checks = {
      green: g.status === 'done' && JSON.stringify(g.path) === JSON.stringify(['decision', 'done']) && g.calls === 1 && g.prompt.includes('tests') && g.output?.result?.choice === 'repair' && g.output?.result?.why === 'tests failed' && g.output?.evidence?.brain?.provider === 'sim-provider' && g.output?.evidence?.brain?.model === 'sim-model',
      red: ['offline', 'invalid', 'offmenu'].every(mode => observed[mode].status === 'failed' && observed[mode].calls === 1 && !!observed[mode].error && !observed[mode].path.includes('done')),
    };
    recorder.event('brain-decider', { checks, observed });
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'production brain decider behavior mismatch', diff: JSON.stringify({ checks, observed }) };
  },
}];
