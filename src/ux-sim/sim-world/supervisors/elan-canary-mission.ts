// Synthetic organ events enter startElan, then the same daily writer used by the cron.
// Process lifecycle edges are n/a: this slice adds no process spawning or reaping.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runDailyCanary, loadCanaryPolicy, readDailyCanary } from '../../../kit/elan-canary/daily.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../../../loop-agent/v5/elan-life.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import { insideGitCheckout, type openTemplateElan } from '../../../loop-agent/v5/elan-template-run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-ELAN-CANARY-MISSION-PROOF',
  title: 'Daily mission rows measure completion and hint-free completion without resampling failures',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const compiled = lintAgentDir(join(repo, 'graphs/loop-agents/_templates/mission'), { triggersDir: join(repo, 'graphs/triggers') }).compiled;
    if (!compiled) throw new Error('Mission template did not compile');
    const policy = loadCanaryPolicy();
    const root = join(ctx.universeRoot, 'daily');
    let day = 1, opens = 0;
    const open: typeof openTemplateElan = async (template, req) => {
      opens++;
      if (template !== policy.template || Object.keys(req).sort().join(',') !== 'doneWhen,goal,owner') throw new Error('Unexpected mission hints');
      resetElanWorldCache();
      const dir = join(ctx.universeRoot, `organ-${day}`);
      mkdirSync(dir, { recursive: true });
      let clock = Date.parse('2026-12-21T00:00:00Z');
      const now = () => new Date(clock);
      const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
      const driver = (id: string): FleetDriver => ({ id,
        async spawn(_input, _params, emit) {
          setTimeout(() => emit({ kind: 'result', ok: day !== 3, summary: day === 3 ? 'failed' : 'evidence: done' }), 0);
          return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false };
        },
        async steer() { return 'steered'; }, async collect() { return {}; }, async stop() { return 'stopped'; },
      });
      const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver) });
      const world = () => ({ ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: [] }), name: 'fixture-world', minimal: false,
        host: { hostname: 'fixture-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
        locations: { shell: 'fixture-shell', window: 'fixture-window' }, area: { repo: 'world-repo', host: 'world-host' } });
      const handle = await startElan(req, { template: compiled, fleet, worldGuide: async () => world(), minimalWorld: world,
        memoryPort: () => null, secrets: () => null, skills: () => null, env: {}, now,
        sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); }, log: () => {}, holder: `sample-${day}` });
      if ('refused' in handle) { store.close(); return handle; }
      if (day === 2) await handle.note('retry after 500');
      return { handle, close: () => store.close() };
    };
    const now = () => new Date(`2026-12-${String(day).padStart(2, '0')}T23:59:59Z`);
    const sample = () => runDailyCanary({ stateRoot: root, open, now });
    const [clean, inFlight] = await Promise.all([sample(), sample()]);
    const duplicate = await sample();
    day = 2; const assisted = await sample();
    day = 3; const failed = await sample();
    const failedAgain = await sample();
    day = 4;
    const refused = await runDailyCanary({ stateRoot: root, now, open: async () => ({ refused: 'No organ capacity' }) });
    day = 5;
    const missing = await runDailyCanary({ stateRoot: root, now, open: async (...args) => {
      const o = await open(...args);
      if ('refused' in o) return o;
      return { ...o, handle: { ...o.handle, done: o.handle.done.then(r => ({ ...r, hints: undefined })) } };
    } });
    day = 6;
    // the trigger's folder is an installed package; the body needs the repo to branch from, a bare one included
    const bare = join(root, 'hq', 'repo.git');
    for (const d of ['objects', 'refs']) mkdirSync(join(bare, d), { recursive: true });
    writeFileSync(join(bare, 'HEAD'), 'ref: refs/heads/main');
    let askedIn: string | undefined;
    await runDailyCanary({ stateRoot: root, now, repo: () => bare, open: async (_template, _req, o) => { askedIn = o?.cwd; return { refused: 'recorded' }; } });
    const saved = readDailyCanary(root);
    const checks = [
      inFlight.status === 'running' && inFlight.completionRate === null,
      clean.completionRate === 1 && clean.hintFreeCompletionRate === 1 && clean.hints === 0,
      assisted.completionRate === 1 && assisted.hintFreeCompletionRate === 0 && assisted.hints! > 0,
      failed.completionRate === 0 && failed.hintFreeCompletionRate === 0,
      JSON.stringify(duplicate) === JSON.stringify(clean) && JSON.stringify(failedAgain) === JSON.stringify(failed) && opens === 4,
      refused.status === 'failed' && refused.completionRate === 0 && refused.reason === 'No organ capacity',
      missing.completionRate === 1 && missing.hints === null && missing.hintFreeCompletionRate === 0,
      askedIn === bare && insideGitCheckout(bare) && !insideGitCheckout(join(root, 'hq')),
      saved.length === 6 && saved.every(r => r.finishedAt !== null) && saved[2].status === 'failed',
    ];
    ctx.recorder.event('canary.daily.proof', { checks, rows: saved });
    return checks.every(Boolean) ? { ok: true } : { ok: false, reason: 'Daily canary invariant failed', diff: JSON.stringify({ checks, rows: saved }) };
  },
}];
