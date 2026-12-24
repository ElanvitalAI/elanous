import type { SimWorldScenario } from '../types.js';

// Cell POST-LAND-CORE-50650 proof: the review of PR #50650 deleted four files
// (ops/gcp-project-baseline.ts + its sim test + pack + expect) together with the
// failing tests. This scene proves the restored pair of scenarios is registered
// again and that their source checks still track the CURRENT main evolution —
// the guard branch (case 'guard': case 'launch') and the batched gcloud project
// map (gproj=.project / common=prov=.provider) — so a future drift turns this RED.
// 출처: #50650 — 칸 POST-LAND-CORE-50650 doneProof 'eln sim run land/GOAL-POST-LAND-CORE-50650-PROOF' 경계
const CELL_REF = 'POST-LAND-CORE-50650 · PR #50650 review-fail로 삭제된 4파일 회수 복원 증명'; // 출처: #50650 칸 본문 requiredChange

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-50650-PROOF',
  title: 'Restored GCP baseline scenarios are registered and their checker tracks current main',
  async run(ctx) {
    // Deleting the restored files again makes this import (and the scene) fail outright.
    const { simWorldScenarios: restored } = await import('../ops/gcp-project-baseline.ts');
    const ids = restored.map(s => s.id);
    const results: { id: string; ok: boolean; reason: string | null;
      sourceCheck: Record<string, unknown> | null; synthetic: Record<string, unknown> | null }[] = [];
    for (const scenario of restored) {
      const events: [string, unknown][] = [];
      const out = await scenario.run({
        universeRoot: ctx.universeRoot,
        recorder: { event: (name: string, data: unknown) => events.push([name, data]) },
      } as never);
      results.push({
        id: scenario.id,
        ok: out.ok === true,
        reason: out.ok === true ? null : String(out.reason ?? out.diff ?? 'failed').slice(0, 200),
        sourceCheck: (events.find(([n]) => n === 'gcp.baseline.source-check')?.[1] as Record<string, unknown>) ?? null,
        synthetic: (events.find(([n]) => n === 'gcp.baseline.synthetic-worktree')?.[1] as Record<string, unknown>) ?? null,
      });
    }
    const registered = ids.includes('GCP-PROJECT-BASELINE') && ids.includes('GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE');
    const baseline = results.find(r => r.id === 'GCP-PROJECT-BASELINE');
    const checks = baseline?.sourceCheck ?? {};
    // The checker must assert main's CURRENT text (post-evolution), not the stale literals
    // that the deleted copy froze: guard branch wiring + batched gcloud project map.
    const tracksCurrentMain = checks.spotGuardConnected === true && checks.actuatorReadsOfferProject === true;
    const divergent = results.find(r => r.id === 'GCP-PROJECT-BASELINE-DIVERGENT-WORKTREE');
    const synthetic = divergent?.synthetic ?? null;
    const guardSynthetic = synthetic !== null && synthetic.baselineDefaultIsPearl === true;
    const seen = { cell: CELL_REF, registered, ids, allOk: results.every(r => r.ok),
      tracksCurrentMain, guardSynthetic, results };
    ctx.recorder.event('post-land-50650.proof', seen);
    return seen.registered && seen.allOk && seen.tracksCurrentMain && seen.guardSynthetic ? { ok: true }
      : { ok: false, reason: 'Restored GCP baseline proof regressed', diff: JSON.stringify(seen) };
  },
}];
