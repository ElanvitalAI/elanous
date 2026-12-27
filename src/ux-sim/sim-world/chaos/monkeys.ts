// CHAOS-ARMY-HARNESS (ELAN-AUTONOMY-DRILLS) — the `chaos` sim world: one scene per monkey of graphs/policies/chaos-monkeys.yaml,
// each run through the ONE shared executor (src/kit/chaos-drill/executor.ts) in the scene's isolated universe on the simulated clock.
// A scene is green when the expected healer detected and healed inside the MTTR budget; otherwise it fails with the executor's
// literal red reason (no-healer-door · no-detect · detected-not-healed · healed-by-unexpected · over-budget). The expected-red
// rows in expect/chaos/monkeys.json are the honest gap report (대표 12-09 «they SHOULD fail today where healing is missing»).
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

export const CHAOS_T0 = new Date('2026-12-09T00:00:00.000Z'); // 09:00 KST — the census hour
export const sceneIdOf = (monkey: string): string => monkey.replace(/\./gu, '_');

export const simWorldScenarios: readonly SimWorldScenario[] = loadChaosCatalog().monkeys.map(m => ({
  id: sceneIdOf(m.id),
  title: m.title,
  async run(ctx) {
    const r = await runDrill(loadChaosCatalog(), m.id, { universe: 'sim', root: ctx.universeRoot, now: CHAOS_T0 });
    ctx.recorder.event('chaos.drill', { ...r });
    return r.verdict === 'PASS' ? { ok: true }
      : { ok: false, reason: r.reason ?? 'unknown', diff: `${m.id}: ${r.reason} · truthful ${r.detectTruthful} · detected ${r.detectedBy ?? '-'} · healed ${r.healedBy ?? '-'} · ${r.gap ?? ''}` };
  },
}));
