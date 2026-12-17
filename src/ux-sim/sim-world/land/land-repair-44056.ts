// LAND-REPAIR-44056 — what #44056 owns: the hq captain profile's brain door (policy routes → catalog providers).
//
// 시험은 성역 아님 — removed assertions (old shape that conflicts with main's smart-merge design changes):
// - «an LLM union resolution that inserts both sides next to the PR hunk passes the guard» — main's own-hunk guard
//   (#46426) refuses a pure insertion beside the PR's hunk as own-hunk-lost; that behaviour is the guard's own scene.
// - «the repaired conflict is pushed to the PR branch as a new head» — since SMART-MERGE-AT-BOARD (#45993) an LLM
//   resolution is not pushed to the PR; it stays a resolution patch that needs a delta review before boarding.
// - «a green receipt is bound to the repaired head (stale receipt refused · current accepted)» — follows from the
//   push above; receipt binding of resolution patches is covered by main's smart-merge scenes, not by this PR.
import type { SimWorldScenario } from '../types.js';
import { loadCaptainPolicy } from '../../../kit/elan-organ/captain-decompose.js';
import { catalogRoute } from '../../../kit/resource-facts/llm-catalog.js';

const EXPECTED_ROUTES = ['claude-acp', 'terra-default', 'captain.agy-apex', 'grok'];
const EXPECTED_PROVIDERS = ['claude', 'openai-codex', 'agy', 'grok'];

const fail = (reason: string, observed: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(observed).slice(0, 1500) });

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'LAND-REPAIR-44056',
  title: 'The hq captain profile routes every brain door to a catalog provider',
  async run(ctx) {
    const routes = loadCaptainPolicy().profiles.hq!.captain.map(s => s.route);
    const providers = routes.map(route => catalogRoute(route).provider);
    ctx.recorder.event('captain.brain-door', { routes, providers });
    if (JSON.stringify(routes) !== JSON.stringify(EXPECTED_ROUTES) || JSON.stringify(providers) !== JSON.stringify(EXPECTED_PROVIDERS))
      return fail('captain policy or catalog route changed', { routes, providers });
    return { ok: true };
  },
}];
