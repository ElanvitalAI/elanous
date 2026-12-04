// Done-when: a refused organ launch appears in the result envelope with its unit, organ and exact refusal reason.
// Done-when: the same refusal is emitted through the production loops.elan logger with Elan identity, organ and reason.
// Done-when: a later successful launch completes the unit without erasing the earlier refusal.
import { join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { debug } from '../../../debug/log.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-REFUSAL-IN-ENVELOPE',
  title: 'Engine startup refusal is recorded in its result envelope and logs',
  async run(ctx) {
    resetElanWorldCache();
    const root = ctx.universeRoot;
    mkdirSync(root, { recursive: true });
    const lint = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repo, 'graphs/triggers') });
    if (!lint.ok || !lint.compiled) throw new Error(`template lint: ${lint.errors.join(' · ')}`);
    let calls = 0;
    const driver: FleetDriver = {
      id: 'child-harness',
      async spawn(_input, _policy, emit) {
        calls++;
        if (calls === 1) throw new Error('simulated organ capacity unavailable');
        setTimeout(() => emit({ kind: 'result', ok: true, summary: 'pregate green · ready' }), 0);
        return { ref: 'fake-organ', registryId: 'organ:fake-organ', adopt: false };
      },
      async steer() { return 'steered'; }, async collect() { return {}; }, async stop() { return 'stopped'; },
    };
    let clock = Date.parse('2026-12-02T23:00:00Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(root, 'registry.sqlite'), now);
    const world = minimalWorld({ stateRoot: join(root, 'state'), localOrgan: 'child-harness', cwd: root, universe: 'sim', envKeep: ['PATH'] });
    try {
      const fleet = createWorkerFleet({ store, drivers: [driver] });
      const handle = await startElan({ goal: 'repair PR and bring it to ready state', doneWhen: ['probe:pr-ready'], items: ['repair-unit'], owner: 'SIM', area: { repo: 'sim-repo' } }, {
        template: lint.compiled, fleet, worldGuide: null, minimalWorld: () => world,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise<void>(r => setTimeout(r, 1)); },
        log: (event, data) => debug.log('loops.elan', event, data), holder: `sim-${ctx.seed}`,
      });
      if ('refused' in handle) throw new Error(`Elan startup: ${handle.refused}`);
      const result = await handle.done;
      const entries = debug.events(500).filter(e => e.category === 'loops.elan' && e.event === 'elan.organ.refused');
      const log = entries.find(e => (e.data as Record<string, unknown> | undefined)?.elan === result.id);
      ctx.recorder.event('organ.refusal.observed', { organs: result.organs, log: log?.data, verdict: result.verdict, calls });
      const refused = result.organs.find(o => o.unit === 'repair-unit' && o.organ === 'child-harness' && o.ok === null && o.refused === 'child-harness spawn: simulated organ capacity unavailable');
      if (!refused) return { ok: false, reason: 'result envelope lacks organ launch refusal reason', diff: `expected refused organ in result envelope, got ${JSON.stringify(result.organs)}` };
      const data = log?.data as Record<string, unknown> | undefined;
      if (!data || data.rung !== 'child-harness' || data.refused !== 'child-harness spawn: simulated organ capacity unavailable') return { ok: false, reason: 'refusal missing from loops.elan log', diff: `expected refusal log, got ${JSON.stringify(data)}` };
      if (result.verdict !== 'done' || calls !== 2 || !result.units.some(u => u.unit === 'repair-unit' && u.done)) return { ok: false, reason: 'retry did not complete after refusal', diff: `expected done after two launches, got ${JSON.stringify({ verdict: result.verdict, calls, units: result.units })}` };
      return { ok: true };
    } finally { store.close(); }
  },
}];
