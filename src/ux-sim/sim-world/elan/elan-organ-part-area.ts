// Done when: three parts of one dev-mission organ (same template · same repo area · member isolation worktree) run at the SAME time —
//            each claims its own lane (its organ lease), none is refused «locked» (12-04: one-active-per-area locked the 2nd and 3rd part).
// Done when: a lane-less Elan on that area is still locked while a part runs (the whole-area rule stays for unisolated work).
// Done when: every part ends its own row (no active row left behind).
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from '../../../loop-agent/v5/elan-life.js';
import { createElanLedger } from '../../../loop-agent/v5/elan-ledger.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

const repoRoot = resolve(import.meta.dir, '../../../..');
const PARTS = ['slot-1', 'slot-2', 'slot-3'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ORGAN-PART-AREA',
  title: 'Organ parts of the same repo run together in their own lanes',
  async run(ctx) {
    resetElanWorldCache();
    const compiled = lintAgentDir(join(repoRoot, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(repoRoot, 'graphs/triggers') });
    if (!compiled.compiled || !compiled.ok) return { ok: false, diff: `template: ${compiled.errors.join(', ')}` };
    const repo = join(ctx.universeRoot, 'fixture-repository'); mkdirSync(repo, { recursive: true });
    let clock = Date.parse('2026-12-04T00:00:00Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'registry.sqlite'), now);
    // the bodies answer only after all three parts are up AND the lane-less probe ran — the parts are still active when it claims
    let spawned = 0; let released = false; const waiting: (() => void)[] = [];
    const make = (id: string): FleetDriver => ({
      id,
      async spawn(_input, _policy, emit) {
        spawned += 1; const n = spawned;
        const answer = () => setTimeout(() => emit({ kind: 'result', ok: id === 'child-harness', summary: id === 'child-harness' ? 'pregate green · ready' : 'pregate red' }), 0);
        if (released) answer(); else waiting.push(answer);
        return { ref: `${id}-${n}`, registryId: `organ:${id}-${n}`, adopt: false };
      },
      async collect() { return {}; },
      async stop(ref) { return `stopped ${ref}`; },
    });
    try {
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(make) });
      const w0 = minimalWorld({ stateRoot: join(ctx.universeRoot, 'state'), localOrgan: 'subagent', cwd: repo, universe: 'sim', envKeep: ['PATH'] });
      const world = { ...w0, name: 'federation', minimal: false, organs: ['subagent', 'hand', 'child-harness', 'ta'], locations: { repo, train: repo, gate: repo }, secrets: [], skillsAvailable: [],
        // a synthetic idle host: the scene judges the ledger, never the load of the machine it runs on
        host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 } };
      const ledger = createElanLedger(world.ledgerRoot, now);
      const deps: ElanDeps = {
        template: compiled.compiled, fleet, worldGuide: async () => world, minimalWorld: () => w0,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => undefined, holder: 'sim',
        ledger: () => ledger,
      };
      const req = (lane: string | null) => ({ goal: 'Repair the refused PR and make it ready with a fresh receipt', doneWhen: ['probe:pr-ready'], owner: 'organ:dev-mission',
        parent: lane ? `organ:dev-mission:${lane}` : null, area: { repo: 'fixture' }, lane });
      const handles = [];
      for (const lane of PARTS) {
        const h = await startElan(req(lane), { ...deps, holder: `sim-${lane}` });
        ctx.recorder.event('elan.start', { lane, refused: 'refused' in h ? h.refused : null });
        if ('refused' in h) return { ok: false, diff: `part ${lane} refused: ${h.refused}` };
        handles.push(h);
      }
      const solo = await startElan(req(null), { ...deps, holder: 'sim-solo' });
      ctx.recorder.event('elan.start', { lane: null, refused: 'refused' in solo ? solo.refused : null });
      if (!('refused' in solo) || !solo.refused.startsWith('locked')) return { ok: false, diff: `lane-less Elan was not locked: ${JSON.stringify('refused' in solo ? solo.refused : solo.id)}` };
      released = true; for (const go of waiting.splice(0)) go();
      const results = await Promise.all(handles.map(h => h.done));
      ctx.recorder.event('elan.results', { verdicts: results.map(r => r.verdict) });
      const left = ledger.list(compiled.compiled.id).filter(r => r.state === 'active');
      if (left.length) return { ok: false, diff: `rows left active: ${left.map(r => r.id).join(' · ')}` };
      if (results.some(r => r.verdict !== 'done')) return { ok: false, diff: `parts not done: ${results.map(r => `${r.id}:${r.verdict}:${r.reason}`).join(' · ')}` };
      return { ok: true };
    } finally { store.close(); }
  },
}];
