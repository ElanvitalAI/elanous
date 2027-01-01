// LAND-REPAIR-64559 — verify #64559 works together with main's newer code via product functions.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as oneContractScenarios } from '../fleet/AGENT-PATTERNS-ONE-CONTRACT.js';
import { simWorldScenarios as causeElsewhereScenarios } from './cause-elsewhere-c2d5042545.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-64559-PROOF',
    title: 'PR #64559 works with main and satisfies proof-only gate when justified',
    async run(ctx) {
      // C1 + E1 + U1: both AGENT-PATTERNS-ONE-CONTRACT (with main's pinned digests) and CAUSE-ELSEWHERE-C2D5042545 pass.
      const contractResult = await oneContractScenarios[0]!.run(ctx);
      assert.deepEqual(contractResult, { ok: true });

      const causeResult = await causeElsewhereScenarios[0]!.run(ctx);
      assert.deepEqual(causeResult, { ok: true });

      // Verify proofOnly refuses sim-only changes naming AGENT-PATTERNS-ONE-CONTRACT without body justification,
      // and accepts them once the PR body explains why only tests/scenes changed.
      const policy = parseLandTrainPolicy(
        readFileSync(join(resolve(import.meta.dir, '../../../..'), 'graphs/policies/land-train.yaml'), 'utf8'),
      );
      const simFiles = [
        { path: 'src/ux-sim/sim-world/fleet/AGENT-PATTERNS-ONE-CONTRACT.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/supervisors/cause-elsewhere-c2d5042545.ts', removed: '0' },
      ];
      const baseFacts: ProofFacts = {
        ...policy.proofOnly!,
        kinds: policy.systemLands!.kinds,
        body: 'CAUSE-ELSEWHERE-C2D5042545',
        names: ['AGENT-PATTERNS-ONE-CONTRACT'],
        cells: [{ id: 'AGENT-PATTERNS-ONE-CONTRACT', kind: 'code', owner: 'OP' }],
      };
      const refused = proofOnly(simFiles, baseFacts);
      assert.equal(refused?.cell, 'AGENT-PATTERNS-ONE-CONTRACT');

      const accepted = proofOnly(simFiles, {
        ...baseFacts,
        body: 'Changes: tests only — CAUSE-ELSEWHERE-C2D5042545 only updates the simulation verifier fixture',
      });
      assert.equal(accepted, null);

      ctx.recorder.event('goal-land-repair-64559-proof', { seed: ctx.seed, ok: true });
      return { ok: true };
    },
  },
];
