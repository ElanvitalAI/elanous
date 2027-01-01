// GOAL-FU-MAIN-9E25987C03780EA3E1E3-PROOF — FU-MAIN-9E25987C03780EA3E1E3: single-vs-organ sim-world handles OOM once per unit, organization hint exclusion, and missing-location wake signals
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { measuredJustified, runSingleVsOrgan, type MissionAb } from '../worker/elan-single-vs-organ.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-9E25987C03780EA3E1E3-PROOF',
    title: 'FU-MAIN-9E25987C03780EA3E1E3: single-vs-organ sim-world handles OOM once per unit, organization hint exclusion, and missing-location wake signals',
    async run(ctx) {
      const rows = await runSingleVsOrgan();
      const byId = Object.fromEntries(rows.map((r): [string, MissionAb] => [r.mission, r]));

      const actual = {
        missionCount: rows.length,
        singleCompleted: rows.filter(r => r.single.completed).length,
        organCompleted: rows.filter(r => r.organ.completed).length,
        singleHintFree: rows.filter(r => r.single.completed && r.single.hints.length === 0).length,
        organHintFree: rows.filter(r => r.organ.completed && r.organ.hints.length === 0).length,
        formed: rows.filter(r => r.escalation.choice === 'form-organ').length,
        organBetter: rows.filter(r => r.organBetter).length,
        justified: measuredJustified(rows),
        lowMem: byId['M-low-mem'] ? [
          byId['M-low-mem'].single.wall,
          byId['M-low-mem'].single.calls,
          byId['M-low-mem'].organ.wall,
          byId['M-low-mem'].organ.calls,
          byId['M-low-mem'].organ.parts,
          byId['M-low-mem'].organ.aggregate?.rounds ?? 0,
          byId['M-low-mem'].escalation.choice,
          byId['M-low-mem'].organBetter,
        ] : null,
        unknownFact: byId['M-unknown-fact'] ? {
          metrics: [
            byId['M-unknown-fact'].single.wall,
            byId['M-unknown-fact'].single.calls,
            byId['M-unknown-fact'].organ.wall,
            byId['M-unknown-fact'].organ.calls,
            byId['M-unknown-fact'].organ.parts,
            byId['M-unknown-fact'].organ.aggregate?.rounds ?? 0,
            byId['M-unknown-fact'].escalation.choice,
            byId['M-unknown-fact'].organBetter,
          ],
          asks: [byId['M-unknown-fact'].single.asks, byId['M-unknown-fact'].organ.asks],
          singleAutopsies: byId['M-unknown-fact'].single.autopsies,
        } : null,
        flakyNet: byId['M-flaky-net'] ? {
          metrics: [
            byId['M-flaky-net'].single.wall,
            byId['M-flaky-net'].single.calls,
            byId['M-flaky-net'].organ.wall,
            byId['M-flaky-net'].organ.calls,
            byId['M-flaky-net'].organ.parts,
            byId['M-flaky-net'].organ.aggregate?.rounds ?? 0,
            byId['M-flaky-net'].escalation.choice,
            byId['M-flaky-net'].organBetter,
          ],
          singleAutopsies: byId['M-flaky-net'].single.autopsies,
        } : null,
        enterpriseAsks: byId['M-enterprise'] ? [byId['M-enterprise'].single.asks, byId['M-enterprise'].organ.asks] : null,
        noGithubTokenAsks: byId['M-no-github-token'] ? [byId['M-no-github-token'].single.asks, byId['M-no-github-token'].organ.asks] : null,
      };

      ctx.recorder.event('fu-main-9e25987c.ab', actual);

      const expected = {
        missionCount: 12,
        singleCompleted: 12,
        organCompleted: 12,
        singleHintFree: 12,
        organHintFree: 12,
        formed: 9,
        organBetter: 8,
        justified: { parallel: true, skills: false, stall: false },
        lowMem: [157, 109, 118, 132, 3, 1, 'stay-single', false],
        unknownFact: {
          metrics: [158, 110, 84, 119, 3, 1, 'form-organ', true],
          asks: [1, 3],
          singleAutopsies: ['land → land-repair', 'land → land-repair', 'land → land-repair', 'land → land-repair'],
        },
        flakyNet: {
          metrics: [207, 149, 108, 156, 3, 1, 'form-organ', true],
          singleAutopsies: ['si → recover', 'si → recover', 'land → land-repair', 'land → land-repair', 'land → land-repair', 'land → land-repair'],
        },
        enterpriseAsks: [1, 3],
        noGithubTokenAsks: [1, 3],
      };

      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(
          'fu-main-9e25987c-mismatch',
          JSON.stringify({ actual, expected }),
        );
      }

      return { ok: true };
    },
  },
];
