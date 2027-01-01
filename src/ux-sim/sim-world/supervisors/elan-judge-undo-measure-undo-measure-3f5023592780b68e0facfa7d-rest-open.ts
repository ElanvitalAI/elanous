import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import { currentHashes, readUndoStore, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import { simWorldScenarios as shippedFuMain } from './GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF.js';
import { simWorldDevices } from './build-sim-device.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export { simWorldDevices };

const ID = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-3F5023592780B68E0FACFA7D-REST-OPEN';
const CELL = 'FU-MAIN-C4533FB3BED3337E8244';
const SCENE = 'supervisors/GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF';
const SCENE_FILE = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF.ts';
const PACK_FILE = 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF.yaml';
const PRODUCT_FILE = 'src/land/train-gates-without-types.ts';
const NOW = '2026-12-31T00:00:00.000Z';

const ROW_TEXTS = {
  C1: 'The real spawn call typechecks with Next environment types',
  E1: 'Removing NODE_ENV restores TS2769',
  U1: 'Focused runtime tests pass for train-gates-without-types',
} as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Sealed undo records for each missing row of FU-MAIN-C4533FB3BED3337E8244 answer the judge',
  devices: ['TWO-TIER-CLOCK-POLICY'],
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, ok: boolean, detail?: unknown) => {
      if (!ok) failures.push(detail === undefined ? label : `${label} (observed=${JSON.stringify(detail)})`);
    };

    const fuMainScene = shippedFuMain[0];
    if (!fuMainScene) return simWorldFailure('E1: shipped GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF is missing', ID);
    const fuMainRoot = join(ctx.universeRoot, `fu-main-${ctx.seed}`);
    mkdirSync(fuMainRoot, { recursive: true });
    const fuMainResult = await fuMainScene.run({ ...ctx, universeRoot: fuMainRoot });
    check('E1: shipped GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF stays green on main', fuMainResult.ok === true, fuMainResult);

    const root = mkdtempSync(join(ctx.universeRoot, 'undo-open-'));
    const repo = join(root, 'repo');
    const emptyState = join(root, 'empty-state');
    const sealedState = join(root, 'sealed-state');
    const unreadableState = join(root, 'unreadable-state');
    mkdirSync(repo, { recursive: true });
    mkdirSync(emptyState, { recursive: true });
    writeFileSync(unreadableState, 'not a directory');

    try {
      const git = (...args: string[]) => {
        const res = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]);
        if (res.status !== 0) throw new Error(res.stderr || `git ${args.join(' ')} failed`);
        return res.stdout.trim();
      };
      const put = (rel: string, content: string) => {
        mkdirSync(dirname(join(repo, rel)), { recursive: true });
        writeFileSync(join(repo, rel), content);
      };

      git('init', '-q');
      put(PACK_FILE, `schema: 1\nworld: supervisors\nscenarios:\n  - id: GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF\n    module: ${SCENE_FILE}\n`);
      put(SCENE_FILE, `import { check as productCheck } from '../../../land/train-gates-without-types.js';\nexport const run = () => productCheck();\n`);
      put(PRODUCT_FILE, `export const check = () => ({ NODE_ENV: 'test', ok: true });\n`);
      git('add', '.');
      git('commit', '-qm', 'land FU-MAIN-C4533FB3BED3337E8244 (#64900)');
      const main = git('rev-parse', 'HEAD');

      // Produce a real unified diff against main for the product file.
      put(PRODUCT_FILE, `export const check = () => ({ ok: false });\n`);
      const patch = `${git('diff', '--full-index', '--', PRODUCT_FILE)}\n`;
      put(PRODUCT_FILE, `export const check = () => ({ NODE_ENV: 'test', ok: true });\n`);

      const proof = { kind: 'sim', ref: SCENE, status: 'exists' } as const;
      const contract: GoalContract = {
        contract: 'goal-contract@1',
        sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: ROW_TEXTS.C1, security4: 'none', proof }],
        edges: [{ id: 'E1', case: ROW_TEXTS.E1, expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: ROW_TEXTS.U1, proof }],
      };

      const hashes = currentHashes(repo, main, SCENE, [PRODUCT_FILE]);
      const rowIds = ['C1', 'E1', 'U1'] as const;
      const rows: RowParts[] = rowIds.map(row => ({
        cell: CELL,
        row,
        textHash: rowTextHash(row === 'U1' ? `test: ${ROW_TEXTS[row]}` : ROW_TEXTS[row]),
        scene: SCENE,
        parts: [{ text: ROW_TEXTS[row] }],
        at: NOW,
      }));
      const records: Measurement[] = rowIds.map(row => ({
        cell: CELL,
        row,
        part: ROW_TEXTS[row],
        rowHash: rowTextHash(row === 'U1' ? `test: ${ROW_TEXTS[row]}` : ROW_TEXTS[row]),
        scene: SCENE,
        sceneFiles: hashes.sceneFiles,
        productFiles: hashes.productFiles,
        commit: main,
        patch,
        firstRedLine: `${row}: ${ROW_TEXTS[row]} failed without fix`,
        greenSeeds: [1, 2, 3, 4, 5],
        without: 'red',
        server: 'sim-local',
        time: NOW,
      }));

      // Unsealed records are rejected before sealing.
      const unsealedCheck = sealedOnly(sealedState, records);
      check('C1: unsealed undo records are rejected', unsealedCheck.records.length === 0 && unsealedCheck.unsealed === 3, unsealedCheck);

      // Seal and persist rows + records via the shipped store writer.
      writeUndoStore(sealedState, rows, records);
      const stored = readUndoStore(sealedState);
      const verified = sealedOnly(sealedState, stored.records);
      check('C1: sealed undo records are accepted for all 3 rows', verified.records.length === 3 && verified.unsealed === 0, verified);

      const tampered = { ...stored.records[0]!, part: 'tampered' };
      const tamperedCheck = sealedOnly(sealedState, [tampered]);
      check('U1: tampered undo record is rejected', tamperedCheck.records.length === 0 && tamperedCheck.unsealed === 1, tamperedCheck);

      const emptyRound = undoRowRound(emptyState, repo, main, () => emptyState);
      check('C1: missing undo records leave rows unproven', emptyRound(CELL, 'C1', ROW_TEXTS.C1, SCENE, new Set([SCENE])) === undefined);

      const unreadRound = undoRowRound(unreadableState, repo, main, () => unreadableState);
      check('U1: unreadable undo store fails closed', unreadRound.error !== undefined && unreadRound(CELL, 'C1', ROW_TEXTS.C1, SCENE, new Set([SCENE])) === undefined, unreadRound.error);

      const round = undoRowRound(sealedState, repo, main, () => sealedState);
      const passedSet = new Set([SCENE]);
      check('C1: undoRowRound proves C1 from sealed record', typeof round(CELL, 'C1', ROW_TEXTS.C1, SCENE, passedSet) === 'string' && !!round.seal(CELL, 'C1', ROW_TEXTS.C1, SCENE, passedSet));
      check('E1: undoRowRound proves E1 from sealed record', typeof round(CELL, 'E1', ROW_TEXTS.E1, SCENE, passedSet) === 'string');
      check('U1: undoRowRound proves U1 from sealed record', typeof round(CELL, 'U1', `test: ${ROW_TEXTS.U1}`, SCENE, passedSet) === 'string');

      const summaries = ['GOAL-FU-MAIN-C4533FB3BED3337E8244-PROOF'].flatMap(scenario =>
        [1, 2, 3, 4, 5].map(seed => ({
          runId: `64900-${main.slice(0, 12)}-s${seed}-${scenario}`,
          summary: {
            scenarios: ['legacy', 'graph'].map(engine => ({
              world: 'supervisors',
              scenario,
              engine,
              seed,
              expected: 'green',
              actual: 'pass',
              verdict: 'pass',
              diffFirstLine: null,
              observedReason: null,
              dir: 'd',
              wallMs: 1,
            })),
          },
        }))
      );
      const facts = new Map<number, PrFacts>([[64900, {
        pr: 64900,
        merged: true,
        landedHead: main,
        files: [PRODUCT_FILE, SCENE_FILE],
        securityFindings: [],
        binding: { declared: [CELL], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        reviewCoreClear: true,
        securityClear: true,
        receipt: { head: main, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT_FILE], grade: 'L2' },
      }]]);
      const makePorts = (memoryName: string, cells: Map<string, CellIn>, reviewState: string): ButlerPorts => ({
        memory: fileMemory(join(root, memoryName)),
        merged: new Set([64900]),
        freshFacts: () => facts,
        readCell: id => cells.get(id) ?? null,
        simSourceAt: gitSceneSourceAt(repo),
        simSummaries: () => summaries as never,
        sign(id, evidence, expected, _attribution, commitSign) {
          if (cells.get(id)?.status !== expected.status) throw new Error(`stale sign ${id}`);
          commitSign(() => cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }));
        },
        judgeCriterion: async input => ({
          trusted: true,
          policyVersion: 'sim',
          requirements: input.requirements.map(q => ({
            id: q.id,
            classification: 'must' as const,
            fulfilled: !input.sceneReview,
            evidenceIds: [input.evidence[0]?.id ?? 'fixture'],
            reason: input.sceneReview ? 'not measured' : 'fixture',
          })),
        }),
        expireHolds: () => [],
        post: () => null,
        answerHand: () => null,
        escalateHand: () => null,
        cellReviewContext: { stateRoot: reviewState, repo, main, undoRoot: () => reviewState },
      });

      const makeCells = () => new Map<string, CellIn>([[
        CELL,
        { id: CELL, title: CELL, status: 'yellow', owner: 'OP', contract, evidence: '#64900 merged', doneCriterion: ROW_TEXTS.C1 },
      ]]);

      const beforeView: ButlerView = { now: new Date(NOW), version: '0.4.34', cells: [...makeCells().values()], prFacts: facts, holds: [], blocks: [], hands: [] };
      const beforeTick = await runTick(beforeView, makePorts('mem-before', makeCells(), emptyState));
      check('C1: judge refuses to sign without sealed undo records', !beforeTick.signed.includes(CELL), beforeTick);

      const afterCells = makeCells();
      const afterView: ButlerView = { now: new Date(NOW), version: '0.4.34', cells: [...afterCells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
      const afterTick = await runTick(afterView, makePorts('mem-after', afterCells, sealedState));
      check('U1: judge signs FU-MAIN-C4533FB3BED3337E8244 through shipped runTick with sealed undo records', afterTick.signed.includes(CELL) && afterCells.get(CELL)?.status === 'green', afterTick);

      ctx.recorder.event('undo.measure.rest-open.verified', {
        cell: CELL,
        sealedRecords: verified.records.length,
        beforeSigned: beforeTick.signed,
        afterSigned: afterTick.signed,
        failures,
      });

      return failures.length ? simWorldFailure(failures.join(' | '), ID) : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
