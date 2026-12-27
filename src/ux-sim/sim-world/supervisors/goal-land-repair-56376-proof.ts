// GOAL-LAND-REPAIR-56376-PROOF — C1 E1 U1 · #56376 merged proof check and proof-only gate behavior for CLEAR-WORLDS-9D3DA4307975
import assert from 'node:assert/strict';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as clearWorldsProof } from './goal-clear-worlds-9d3da4307975-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'GOAL-LAND-REPAIR-56376-PROOF';
const CELL_ID = 'CLEAR-WORLDS-9D3DA4307975';

const PR_FILES = [
  { path: 'src/ux-sim/sim-world/supervisors/goal-clear-worlds-9d3da4307975-proof.ts', removed: '0' },
  { path: 'src/ux-sim/worlds/expect/supervisors/goal-clear-worlds-9d3da4307975-proof.json', removed: '0' },
  { path: 'src/ux-sim/worlds/packs/supervisors/goal-clear-worlds-9d3da4307975-proof.yaml', removed: '0' },
] as const;

const BASE_FACTS: ProofFacts = {
  kinds: [
    ['docs', /^docs\/|\.md$/],
    ['tests', /\.test\.[cm]?[tj]sx?$|^src\/ux-sim\/|^scripts\/ratchets\//],
  ],
  extra: /^tests?\/|(^|\/)[^/]+\.(spec|e2e)\.[cm]?[tj]sx?$/,
  exemptKinds: ['measure', 'decision', 'umbrella', 'judge-evidence', 'sim-scene'],
  exemptIds: /^(FU-MAIN-|MAIN-RED-|MAIN-BROKEN-|MAIN-TYPES-|SIM-SCENE-|SCENE-AUTHOR-)/,
  body: '',
  names: [CELL_ID],
  cells: [{ id: CELL_ID, kind: 'code', owner: 'OP' }],
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: ID,
    title: 'C1 E1 U1 · #56376 merged proof check and proof-only gate behavior for CLEAR-WORLDS-9D3DA4307975',
    async run(ctx) {
      try {
        // C1: #56376's merged proof scene (webchat-grounding 6/6 + fleet-conductor retry/harvest) passes on HEAD.
        const merged = await clearWorldsProof[0]!.run(ctx);
        if (!merged.ok) return simWorldFailure(`${ID} merged proof failed: ${merged.reason ?? merged.diff}`, merged.diff);

        // E1: without a product change or `Changes: tests only — <why>` in the PR body, proofOnly refuses #56376.
        const refused = proofOnly(PR_FILES, BASE_FACTS);
        assert.deepEqual(refused, {
          cell: CELL_ID,
          owner: 'OP',
          reason: `proof only: ${CELL_ID} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.`,
        });

        // U1: with `Changes: tests only — <why>` in the PR body (or a product file), proofOnly admits #56376 repeatedly.
        const admittedBody = proofOnly(PR_FILES, {
          ...BASE_FACTS,
          body: 'Changes: tests only — webchat-grounding already passes on origin/main; no product defect remains',
        });
        const admittedBodyRepeat = proofOnly(PR_FILES, {
          ...BASE_FACTS,
          body: 'Changes: tests only — webchat-grounding already passes on origin/main; no product defect remains',
        });
        assert.equal(admittedBody, null);
        assert.equal(admittedBodyRepeat, null);
        assert.equal(proofOnly([], BASE_FACTS), null);

        ctx.recorder.event('land.repair.56376.verified', {
          cell: CELL_ID,
          refusedWithoutBody: Boolean(refused),
          admittedWithTestsOnlyBody: admittedBody === null,
        });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure(`${ID} verification failed`, msg);
      }
    },
  },
];
