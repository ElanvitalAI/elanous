import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadModelArgvSeeds } from '../fleet/child-harness-eln-model-argv.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CHILD-HARNESS-ELN-MODEL-ARGV-4-PROOF',
  title: 'A restarted fleet preserves the exited child and launches the next selected model',
  async run(ctx) {
    const [first, second] = loadModelArgvSeeds();
    if (!first || !second || first.expectedEnv === second.expectedEnv) {
      return simWorldFailure('Two distinct model fixtures are required');
    }
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const db = join(ctx.universeRoot, 'registry.sqlite');
    const expected = new Map<string, string>();
    for (const fixture of [first, second]) {
      ctx.recorder.step(`launch:${fixture.id}`);
      // Only the database survives the restart. Exercise registration and exit via the fleet.
      const store = new WorkerRegistryStore(db);
      try {
        const starts: { argv: readonly string[]; model?: string }[] = [];
        const driver = createChildHarnessFleetDriver({
          git(_cwd, args) {
            if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
            return args[0] === 'rev-parse' ? 'base0\n' : '';
          },
          start(argv, _cwd, env) {
            starts.push({ argv, model: env.ELANOUS_LLM_MODEL });
            const child = Object.assign(new EventEmitter(), {
              stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true,
            });
            queueMicrotask(() => child.emit('close', 1));
            return child as unknown as ChildProcess;
          },
          rssBytes: () => null,
        });
        const fleet = createWorkerFleet({ store, drivers: [driver] });
        const spawn = await fleet.spawn({
          target: 'child-harness', owner: 'sim', goal: fixture.goal,
          params: { repo, runtime: 'eln-model', model: fixture.model, budget: JSON.stringify({ turns: 1 }) },
        });
        if (!spawn.ok) return simWorldFailure(spawn.refused);
        await setImmediate();
        const end = await fleet.collect(spawn.workerId);
        const start = starts[0];
        ctx.recorder.event('child.exit', { starts, end });
        if (starts.length !== 1 || !start || start.model !== fixture.expectedEnv
          || start.argv.some(arg => /^--(provider|model)(=|$)/.test(arg))
          || start.argv.at(-3) !== 'agent' || start.argv.at(-2) !== '--json'
          || !start.argv.at(-1)?.startsWith(fixture.goal)) {
          return simWorldFailure(`Incorrect model environment or argv for ${fixture.id}`);
        }
        if ('refused' in end || !end.final || end.state !== 'failed' || end.result?.ok !== false) {
          return simWorldFailure('Child exit did not produce a terminal failure');
        }
        if (expected.has(spawn.workerId)) return simWorldFailure('Restart reused a child identity');
        expected.set(spawn.workerId, fixture.expectedEnv);
      } finally {
        store.close();
      }
      const reopened = new WorkerRegistryStore(db);
      try {
        const rows = reopened.listWorkers();
        ctx.recorder.event('registry.reopened', { states: rows.map(row => row.actualState) });
        if (rows.length !== expected.size || rows.some(row => row.actualState !== 'failed'
          || !expected.has(row.id) || JSON.parse(row.capabilitiesJson ?? '{}').model !== expected.get(row.id))) {
          return simWorldFailure('Restart lost child state or left an active worker');
        }
      } finally {
        reopened.close();
      }
    }
    return { ok: true };
  },
}];
