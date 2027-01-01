// ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-4BC00A11C90E13352D9B00D9-REST-OPEN-1 — MAIN-TYPES-OPEN-ROW-LIST-PROOF
// Drives the shipped row-review, settlement-gap, and open-rows entries to prove that
// MAIN-TYPES-963A7CD21A1B excludes rows completed on main with scene evidence while
// retaining unmeasured and unproved rows as unknown.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { settledFromContract, settlementGaps, type SettlementEvidence } from '../../../kit/goal-contract/settled.js';
import { ROW_NOT_SEEN, reviewSceneRows } from '../../../kit/requirement-judge/scene-row-review.js';
import { openRows } from '../../../worker/open-rows.js';
import { simWorldScenarios as mainTypes963Proof } from './goal-main-types-963a7cd21a1b-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const COMPLETED_SCENE = 'supervisors/GOAL-MAIN-TYPES-963A7CD21A1B-PROOF';
const COMPLETED_SCENE_FILE = 'src/ux-sim/sim-world/supervisors/goal-main-types-963a7cd21a1b-proof.ts';
const UNMEASURED_SCENE = 'supervisors/MAIN-TYPES-963A7CD21A1B-UNMEASURED';
const UNPROVED_SCENE = 'supervisors/MAIN-TYPES-963A7CD21A1B-UNPROVED';
const COMPLETED_CHECK_LINE = "if (checked.records.length !== 1 || checked.records[0]?.part !== 'part' || checked.unsealed !== 2) {";

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-OPEN-ROW-LIST-PROOF',
    title: 'Open rows stay unknown without measurement and scene proof',
    async run(ctx) {
      // E1: existing main proof for MAIN-TYPES-963A7CD21A1B stays green.
      const existing = mainTypes963Proof.find(s => s.id === 'GOAL-MAIN-TYPES-963A7CD21A1B-PROOF');
      if (!existing) {
        return simWorldFailure('missing shipped GOAL-MAIN-TYPES-963A7CD21A1B-PROOF scenario', 'missing-shipped-scene');
      }
      const existingRoot = join(ctx.universeRoot, `main-types-963a-${ctx.seed}`);
      mkdirSync(existingRoot, { recursive: true });
      const existingResult = await existing.run({ ...ctx, universeRoot: existingRoot });
      if (!existingResult.ok) {
        return simWorldFailure(`shipped GOAL-MAIN-TYPES-963A7CD21A1B-PROOF failed: ${existingResult.diff ?? existingResult.reason}`, 'existing-main-red');
      }

      // C1 (shipped requirement-judge entry): reviewSceneRows + settledFromContract/settlementGaps.
      const contract: GoalContract = {
        contract: 'goal-contract@1',
        sim: { device: 'supervisors', status: 'exists' },
        core: [
          {
            id: 'C1',
            claim: 'Completed main row with scene evidence is excluded from open list',
            security4: 'none',
            proof: { kind: 'sim', ref: COMPLETED_SCENE, status: 'exists' },
          },
        ],
        edges: [
          {
            id: 'E1',
            case: 'Unmeasured row without passed scene proof stays unknown',
            expect: 'pinned',
            proof: { kind: 'sim', ref: UNMEASURED_SCENE, status: 'new' },
          },
        ],
        universe: [
          {
            id: 'U1',
            universe: 'test',
            event: 'Unproved row where reader sees no measurement stays unknown',
            proof: { kind: 'sim', ref: COMPLETED_SCENE, status: 'exists' },
          },
        ],
      };

      const completedSource = readFileSync(join(REPO_ROOT, COMPLETED_SCENE_FILE), 'utf8');
      const evidence: SettlementEvidence = {
        passedProofs: new Set([`sim:${COMPLETED_SCENE}`]),
        deviceRegistered: true,
        reviewCoreClear: true,
        securityClear: true,
      };
      const answers: Record<string, string> = {};
      const passedSceneRows = await reviewSceneRows(
        contract,
        evidence,
        [{ pr: 53381, head: 'a'.repeat(40) }], // source: #53381
        (_head, path) => (path === COMPLETED_SCENE_FILE ? completedSource : null),
        async input => {
          const rowId = input.requirements?.[0]?.id ?? 'C1';
          if (rowId === 'C1') {
            return {
              trusted: true,
              policyVersion: 'test',
              requirements: [{ id: 'C1', classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: COMPLETED_CHECK_LINE }],
            };
          }
          return {
            trusted: true,
            policyVersion: 'test',
            requirements: [{ id: rowId, classification: 'must', fulfilled: false, evidenceIds: [], reason: 'no check measures this row' }],
          };
        },
        {},
        'MAIN-TYPES-963A7CD21A1B',
        undefined,
        undefined,
        null,
        undefined,
        answers,
      );

      const finalEvidence: SettlementEvidence = { ...evidence, passedSceneRows };
      const settled = settledFromContract(contract, finalEvidence);
      const openCore = settlementGaps(contract, finalEvidence, 'core');
      const openEdges = settlementGaps(contract, finalEvidence, 'edges');
      const openUniverse = settlementGaps(contract, finalEvidence, 'universe');

      if (!passedSceneRows.has('C1') || passedSceneRows.has('E1') || passedSceneRows.has('U1')) {
        return simWorldFailure(`unexpected passedSceneRows: ${JSON.stringify([...passedSceneRows])}`, 'passed-rows-mismatch');
      }
      if (answers.C1 !== 'by reader' || answers.E1 !== 'not measured: scene proof has not passed' || answers.U1 !== ROW_NOT_SEEN) {
        return simWorldFailure(`unexpected row answers: ${JSON.stringify(answers)}`, 'row-answers-mismatch');
      }
      if (settled.settled || JSON.stringify(settled.missing) !== JSON.stringify(['edges', 'universe'])) {
        return simWorldFailure(`unexpected settled state: ${JSON.stringify(settled)}`, 'settled-mismatch');
      }
      if (openCore.length !== 0 || openEdges.length !== 1 || openUniverse.length !== 1) {
        return simWorldFailure(`unexpected open gaps: ${JSON.stringify({ openCore, openEdges, openUniverse })}`, 'open-gaps-mismatch');
      }

      // U1 (shipped worker openRows entry): completed main row excluded, unmeasured & unproved retained.
      const checkout = mkdtempSync(join(ctx.universeRoot, 'open-rows-checkout-'));
      try {
        const packDir = join(checkout, 'src/ux-sim/worlds/packs/supervisors');
        mkdirSync(packDir, { recursive: true });
        for (const id of ['GOAL-MAIN-TYPES-963A7CD21A1B-PROOF', 'MAIN-TYPES-963A7CD21A1B-UNMEASURED', 'MAIN-TYPES-963A7CD21A1B-UNPROVED']) {
          writeFileSync(join(packDir, `${id}.yaml`), `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${id}\n    module: src/ux-sim/sim-world/supervisors/${id.toLowerCase()}.ts\n`);
        }
        const goalText = `MAIN-TYPES-963A7CD21A1B open-row list proof\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(contract)}\n\`\`\`\n`;
        const unprovedContract: GoalContract = {
          ...contract,
          universe: [
            {
              id: 'U1',
              universe: 'test',
              event: 'Unproved row where scene fails stays open',
              proof: { kind: 'sim', ref: UNPROVED_SCENE, status: 'new' },
            },
          ],
        };
        const workerGoal = goalText.replace(JSON.stringify(contract), JSON.stringify(unprovedContract));
        const openList = await openRows({
          goal: workerGoal,
          checkout,
          reply: '',
          signal: new AbortController().signal,
          run: async (_cwd, argv) => {
            const ref = argv.find(a => a.startsWith('supervisors/')) ?? '';
            if (ref === COMPLETED_SCENE) return { code: 0, out: 'GREEN' };
            if (ref === UNMEASURED_SCENE) return { code: 1, out: 'setup: simkit: no run was measured' };
            return { code: 1, out: 'FAIL U1' };
          },
        });
        if (
          openList.length !== 2 ||
          openList.some(r => r.id === 'C1') ||
          !openList.some(r => r.id === 'E1' && r.unmeasured === true && r.reason.startsWith(`unmeasured ${UNMEASURED_SCENE}:`)) ||
          !openList.some(r => r.id === 'U1' && r.unmeasured === undefined && r.reason.startsWith(`red ${UNPROVED_SCENE}:`))
        ) {
          return simWorldFailure(`unexpected worker openRows: ${JSON.stringify(openList)}`, 'worker-open-rows-mismatch');
        }

        ctx.recorder.event('main-types.open-row-list', {
          passedSceneRows: [...passedSceneRows],
          answers,
          openGapCounts: { core: openCore.length, edges: openEdges.length, universe: openUniverse.length },
          workerOpenIds: openList.map(r => r.id),
        });
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 1, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-65212-PROOF',
    title: 'Open rows retain main behaviour after the judgment contract repair',
    async run(ctx) {
      const scene = simWorldScenarios.find(s => s.id === 'MAIN-TYPES-OPEN-ROW-LIST-PROOF');
      if (!scene) return simWorldFailure('Missing open-row proof', 'missing-open-row-proof');
      return scene.run(ctx);
    },
  },
];
