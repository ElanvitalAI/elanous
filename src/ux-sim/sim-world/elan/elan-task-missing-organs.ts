// Done when: the real missing-organs command reports the injected task failure in its test universe.
import { resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-TASK-MISSING-ORGANS',
  title: 'Report a task Elan workdir failure in the missing-organs command',
  async run(ctx) {
    const template = lintAgentDir(resolve(repo, 'graphs/loop-agents/_templates/mission'), {
      triggersDir: resolve(repo, 'graphs/triggers'),
    }).compiled;
    if (!template) throw new Error('The mission task template did not compile');

    resetElanWorldCache();
    const now = () => new Date();
    const store = new WorkerRegistryStore(resolve(ctx.universeRoot, 'worker-registry.sqlite'), now);
    const injected = `Synthetic workspace unavailable for seed ${ctx.seed}`;
    const deps: ElanDeps = {
      template, now, holder: ctx.scenarioId,
      fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [] }),
      worldGuide: null,
      minimalWorld: () => {
        const world = minimalWorld({
          stateRoot: ctx.universeRoot, cwd: ctx.universeRoot, localOrgan: 'hand',
          universe: 'sim', envKeep: [],
        });
        return {
          ...world,
          host: { hostname: world.area.host, totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
        };
      },
      memoryPort: () => null, secrets: () => null, skills: () => null, env: {},
      sleep: async () => {},
      log: (event, data) => ctx.recorder.event(event, data),
      workdir: {
        policy: loadElanWorkdirPolicy(),
        resolve: ({ id }) => {
          ctx.recorder.event('task.failure.injected', { id, reason: injected });
          throw new Error(injected);
        },
      },
    };
    const expected = `workdir contract: ${injected}`;
    try {
      const result = await startElan({ goal: 'Inspect the workspace', owner: ctx.scenarioId, doneWhen: ['probe:evidence-row'] }, deps);
      if (!('refused' in result) || result.refused !== expected) {
        return { ok: false, diff: `Expected task failure ${expected}, got ${JSON.stringify(result)}` };
      }
    } finally {
      resetElanWorldCache();
      store.close();
    }

    const cli = await simCli(['elan', 'missing-organs'], {
      mode: 'spawn', stateRoot: ctx.universeRoot,
      allowPaths: [['elan', 'missing-organs']], timeoutMs: 15_000,
    });
    const { stdout } = cli;
    const line = stdout.split('\n').find(row =>
      /^task:mission\s+task-run\s+×1\s+kpi task_failure\s+\[task\]\s+/.test(row) && row.endsWith(expected),
    );
    const ok = cli.exitCode === 0 && line !== undefined;
    ctx.recorder.event('done-when', { ok, expected, line, exitCode: cli.exitCode });
    return ok ? { ok: true } : { ok: false, diff: `Missing CLI row for ${expected}\n${stdout}\n${cli.stderr}` };
  },
}];
