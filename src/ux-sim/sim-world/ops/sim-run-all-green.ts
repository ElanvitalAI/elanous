// Exercise the kernel's real run-all scheduler with fake pack processes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { classifyObservations, planJobs, rankRegressions, runRemoteJobs } from '../../../../scripts/sim-run-all-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIM-RUN-ALL-GREEN',
  title: 'World packs obey the concurrency ceiling',
  async run(ctx) {
    const packs = join(ctx.universeRoot, 'packs');
    mkdirSync(packs, { recursive: true });
    for (let i = 0; i < 8; i++) writeFileSync(join(packs, `sim-world-w${i}.yaml`),
      `schema: 1\nworld: w${i}\nscenarios:\n  - { id: K01, module: src/ux-sim/sim-world/example-scenarios.ts }\n`);
    writeFileSync(join(packs, 'sim-world-expect.json'), JSON.stringify({ schema: 1, entries: {} }));
    let active = 0, peak = 0, calls = 0;
    const summary = await runSimWorlds({ worldId: 'all', seed: 1, engine: 'legacy', only: null, expectBaseFile: null,
      stateRoot: ctx.universeRoot, runId: 'bounded', packRoot: packs, isolate: 'sandbox', hostCapacity: () => ({ cpus: 8, load: 6 }),
      runPack: async () => {
        active++; calls++; peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 25));
        active--;
        return { rows: [], events: [] };
      } });
    ctx.recorder.event('world-concurrency', { peak, calls, worlds: summary.worlds.length });
    if (peak !== 2 || calls !== 8 || summary.worlds.length !== 8)
      return { ok: false, diff: `expected eight worlds at peak 2 under load 6/8; observed peak=${peak} calls=${calls} worlds=${summary.worlds.length}` };
    writeFileSync(join(packs, 'sim-world-w0.yaml'),
      'schema: 1\nworld: w0\nscenarios:\n  - { id: K01, module: src/ux-sim/sim-world/example-scenarios.ts }\n  - { id: K02, module: src/ux-sim/sim-world/example-scenarios.ts }\n');
    const jobs = planJobs(packs);
    const remote = runRemoteJobs(jobs, (job) => ({ where: 'remote', rc: 1, stdout: JSON.stringify({
      schema: 'sim-world.summary/1', worlds: [job.world], only: job.only, seed: 1, engine: 'both',
      scenarios: ['legacy', 'graph'].map((engine) => ({ world: job.world, scenario: job.only, engine, verdict: 'infra-error' })),
    }) }));
    ctx.recorder.event('remote-world-jobs', { jobs: jobs.length, measured: remote.filter((row) => row.status === 'measured').length });
    if (jobs.length !== 9 || remote.filter((row) => row.status === 'measured').length !== 9 ||
        remote.some((row) => row.summary?.scenarios.some((scenario) => scenario.verdict !== 'infra-error')))
      return { ok: false, diff: 'expected nine sharded remote jobs preserving infra-error observations' };
    const probe = jobs.slice(0, 1);
    const head = runRemoteJobs(probe, (job) => ({ where: 'remote', rc: 1, stdout: JSON.stringify({
      schema: 'sim-world.summary/1', worlds: [job.world], only: job.only, seed: 1, engine: 'both',
      scenarios: ['legacy', 'graph'].map((engine) => ({ world: job.world, scenario: job.only, engine, seed: 1, actual: 'fail', verdict: 'regression' })),
    }) }));
    const main = runRemoteJobs(probe, (job) => ({ where: 'remote', rc: 0, stdout: JSON.stringify({
      schema: 'sim-world.summary/1', worlds: [job.world], only: job.only, seed: 1, engine: 'both',
      scenarios: ['legacy', 'graph'].map((engine) => ({ world: job.world, scenario: job.only, engine, seed: 1, actual: 'pass', verdict: 'pass' })),
    }) }));
    const table = classifyObservations(head, main);
    if (table.length !== 2 || table.some((row) => row.classification !== 'true regression'))
      return { ok: false, diff: 'expected two true regressions against passing main' };
    const ranked = rankRegressions(table);
    if (ranked.length !== 1 || ranked[0]?.world !== 'w0' || ranked[0]?.scenario !== 'K01' || ranked[0]?.affected !== 2)
      return { ok: false, diff: 'expected one regression ranked with two affected engines' };
    return { ok: true };
  },
}];
