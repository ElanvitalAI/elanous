import { isDeepStrictEqual } from 'node:util';
import { loadStemPolicy, planHematopoiesis, runCytokineTick, type PoolPlan } from '../../../kit/elan-stem/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-CYTOKINE-DEMAND',
  title: 'Demand grows separate heavy lineages on their declared host class and zero demand contracts them',
  async run(ctx) {
    const policy = loadStemPolicy();
    const nowMs = policy.idleZeroMinutes * 60_000 + ctx.seed;
    const signals = { pwa_build_requests: 1, browser_requests: 1, sim_requests: 1 };
    let applied: PoolPlan | undefined;
    const eventId = `cytokine-${ctx.seed}`;
    const tick = await runCytokineTick({
      root: ctx.universeRoot,
      event: { eventId, dedupeKey: eventId, type: 'cytokine.demand', at: new Date(nowMs).toISOString(), payload: { signals } },
      observe: async (input) => ({ nowMs, lastDemandMs: null, signals: (input as { signals: typeof signals }).signals, cells: [], hostRoom: policy.lineages.stem.max + policy.lineages.browser.max, budgetRoom: policy.lineages.stem.max + policy.lineages.browser.max }),
      apply: async (plan) => { applied = plan; },
    });
    const base = { policy, cells: [], jobs: [], history: [], nowMs, lastDemandMs: nowMs, hostRoom: policy.lineages.stem.max + policy.lineages.browser.max, budgetRoom: policy.lineages.stem.max + policy.lineages.browser.max };
    const lightHost = planHematopoiesis({ ...base, signals, placeClass: policy.hosts[0] });
    const noDemand = planHematopoiesis({ ...base, signals: {}, lastDemandMs: ctx.seed });
    const actual = {
      path: tick.path,
      targets: applied?.targets,
      spawnHosts: applied?.spawnHosts,
      heavyHosts: ['pwa-build', 'browser', 'sim'].map(name => policy.lineages[name].hosts),
      lightHostTargets: ['pwa-build', 'browser', 'sim'].map(name => lightHost.targets[name]),
      noDemandTargets: ['pwa-build', 'browser', 'sim'].map(name => noDemand.targets[name]),
    };
    const expected = { path: ['observe', 'judge', 'gate', 'apply', 'done'], targets: { stem: 1, 'pwa-build': 1, browser: 1, sim: 1 }, spawnHosts: { stem: 'fleet', 'pwa-build': 'spot', browser: 'spot', sim: 'spot' }, heavyHosts: [['spot'], ['spot'], ['spot']], lightHostTargets: [0, 0, 0], noDemandTargets: [0, 0, 0] };
    ctx.recorder.event('elan.cytokine.demand', actual);
    return isDeepStrictEqual(actual, expected) ? { ok: true } : { ok: false, reason: 'cytokine-demand-mismatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
