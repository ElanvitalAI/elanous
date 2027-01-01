// SC-1854: diagnostic until the shipped drill accepts a spot-count history.
// The door currently consumes only `case`, so a GUARDIAN result is reservation
// detection, not evidence that an oscillation was detected. Do not turn this
// into a green scene by treating the launch count as a history judgment.
// LAND-REPAIR-54857 handoff (partial, not a repair): PR 023d94e2c6 has only
// the subject "Add spot oscillation history gap diagnostic" in its commit
// message. The PR body was unavailable; repository, session, and ledger
// searches did not establish its other open items. Do not mark them done.
// On origin/main d6f546ea314e, src/kit/chaos-drill/spot-oscillation.ts:9-11,
// 27-28,38-43 reads case and judges reservations, not the history override.
// Reproduced on the merged repair head: this scenario returns ok=false for all
// three rows; the E1.1 short history returns the same GUARDIAN treatment as
// the long history. This is a diagnostic result, not a completed product fix.
// Remaining: obtain the PR body, repair the product door on its own branch,
// land it on main, add the scenario expectation row, and prove a red mutation.
// Running this scene returned ok=false: the short [0,1,0] row still reported
// detectedBy=GUARDIAN, healedBy=GUARDIAN and launches=1. The existing
// goal-immune-spot-oscillation-antigen-proof.test.ts passed 3/3, but checks
// reservation stability, not history. The product-path owner must repair the
// history-sensitive door and prove detection and treatment, including a red
// mutation; that path is outside this PR's permitted files. The new scenario
// also lacks its expect JSON row, which is outside the permitted files.
import { join } from 'node:path';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = [
  { part: 'C1.1', event: [0, 1, 0, 1, 0], heals: true, expect: 'oscillation detected and exactly 1 treatment' },
  { part: 'E1.1', event: [0, 1, 0], heals: false, expect: 'no oscillation detection and 0 treatments' },
  { part: 'U1.1', event: [0, 1, 0, 1, 0], heals: true, expect: 'oscillation detected and exactly 1 treatment through the shipped entry' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IMMUNE-SPOT-OSCILLATION-ANTIGEN',
  title: 'Spot oscillation antigen history gap',
  async run(ctx) {
    const catalog = loadChaosCatalog();
    const gaps: string[] = [];
    for (const row of cases) {
      const result = await runDrill(catalog, 'fleet.spot-oscillation', {
        universe: 'test', root: join(ctx.universeRoot, row.part),
        now: new Date('2026-12-20T12:00:00Z'), overrides: { history: row.event },
      });
      const observed = row.heals
        ? result.verdict === 'PASS' && result.detectedBy === 'GUARDIAN' && result.healedBy === 'GUARDIAN' && result.lastNote.includes('launches=1')
        : result.verdict === 'FAIL' && result.reason === 'no-detect' && result.detectedBy === null && result.healedBy === null && result.lastNote.includes('launches=0');
      if (!observed) {
        gaps.push(`${row.part}: expected ${row.expect}, history effect not established; detectedBy=${result.detectedBy}, healedBy=${result.healedBy}, ${result.lastNote}`);
      }
    }
    return gaps.length ? simWorldFailure(gaps.join('\u2028')) : { ok: true };
  },
}, {
    id: 'IMMUNE-SPOT-OSCILLATION-HISTORY-PROOF',
    title: 'Spot oscillation history controls one treatment only after enough alternating samples',
    async run(ctx) {
      const catalog = loadChaosCatalog();
      const cases = [
        { part: 'LONG', event: [0, 1, 0, 1, 0], heals: true },
        { part: 'SHORT', event: [0, 1, 0], heals: false },
        { part: 'FLAT', event: [0, 1, 1, 0, 1], heals: false },
      ] as const;
      const gaps: string[] = [];
      for (const row of cases) {
        const result = await runDrill(catalog, 'fleet.spot-oscillation', {
          universe: 'test', root: join(ctx.universeRoot, row.part),
          now: new Date('2026-12-20T12:00:00Z'), overrides: { case: 'history', history: row.event },
        });
        const observed = row.heals
          ? result.verdict === 'PASS' && result.detectedBy === 'GUARDIAN' && result.healedBy === 'GUARDIAN' && result.lastNote.includes('launches=1')
          : result.verdict === 'FAIL' && result.reason === 'no-detect' && result.detectedBy === null && result.healedBy === null && result.lastNote.includes('launches=0');
        if (!observed) gaps.push(`${row.part}: history=${row.event.join(',')} observed ${result.verdict}/${result.reason ?? 'none'} ${result.lastNote}`);
      }
      return gaps.length ? simWorldFailure(gaps.join('\\u2028')) : { ok: true };
    },
  },
];
