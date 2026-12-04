// Done when: every spawned organ receives the world repository as params.repo.
// Done when: after smaller organs fail, the child-harness receives that repository and is not refused.
// Done when: the Elan completes the development task after the child-harness reports ready.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-REPO-PARAM',
  title: 'Elan organ passes its repository to the child harness',
  async run(ctx) {
    resetElanWorldCache();
    const repo = join(ctx.universeRoot, 'fixture-repository');
    mkdirSync(repo, { recursive: true });
    const compiled = lintAgentDir(join(repoRoot, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repoRoot, 'graphs/triggers') });
    if (!compiled.compiled || !compiled.ok) return { ok: false, diff: `template: ${compiled.errors.join(', ')}` };
    let clock = Date.parse('2026-12-04T00:00:00Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'), now);
    const observed: { organ: string; repo: unknown; accepted: boolean }[] = [];
    const make = (id: string): FleetDriver => ({
      id,
      async spawn(input, _policy, emit) {
        const received = (input.params as { repo?: unknown } | undefined)?.repo;
        const accepted = id !== 'child-harness' || (typeof received === 'string' && received.length > 0);
        observed.push({ organ: id, repo: received, accepted });
        ctx.recorder.event('organ.spawn', { organ: id, repo: received ?? null, accepted });
        if (!accepted) throw new Error('a child harness needs params.repo');
        setTimeout(() => emit({ kind: 'result', ok: id === 'child-harness', summary: id === 'child-harness' ? 'pregate green · ready' : 'pregate red' }), 0);
        return { ref: `${id}-${observed.length}`, registryId: `organ:${id}-${observed.length}`, adopt: false };
      },
      async collect() { return {}; },
      async stop(ref) { return `stopped ${ref}`; },
    });
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(make) });
      const base = minimalWorld({ stateRoot: join(ctx.universeRoot, 'state'), localOrgan: 'subagent', cwd: repo, universe: 'sim', envKeep: ['PATH'] });
      const world = { ...base, name: 'federation', minimal: false, organs: ['subagent', 'hand', 'child-harness', 'ta'], locations: { repo }, secrets: [], skillsAvailable: [] };
      const deps: ElanDeps = {
        template: compiled.compiled, fleet, worldGuide: async () => world, minimalWorld: () => base,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'sim',
      };
      const handle = await startElan({ goal: 'Repair the refused PR and make it ready with a fresh receipt', doneWhen: ['probe:pr-ready'], owner: 'TRAIN', area: { repo: 'fixture' } }, deps);
      if ('refused' in handle) return { ok: false, diff: `start refused: ${handle.refused}` };
      const result = await handle.done;
      ctx.recorder.event('elan.result', { verdict: result.verdict, reason: result.reason });
      if (!observed.length || observed.some(o => o.repo !== join(ctx.universeRoot, 'fixture-repository'))) return { ok: false, diff: `organ repo: ${JSON.stringify(observed)}` };
      if (!observed.some(o => o.organ === 'child-harness' && o.accepted)) return { ok: false, diff: `child-harness not accepted: ${JSON.stringify(observed)}` };
      if (result.verdict !== 'done' || result.reason !== 'done-when passed') return { ok: false, diff: `task not done: ${result.verdict} ${result.reason}` };
      return { ok: true };
    } finally { store.close(); }
  },
}];
