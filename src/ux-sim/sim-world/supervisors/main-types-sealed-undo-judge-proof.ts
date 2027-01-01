import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { currentHashes, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { assessRow, type Measurement } from '../../../kit/undo-records/assessment.js';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import { simWorldScenarios as openRowsProof } from './main-types-open-row-list-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CELL = 'MAIN-TYPES-963A7CD21A1B';
const PROOF_SCENE = 'supervisors/MAIN-TYPES-SEALED-UNDO-JUDGE-PROOF';
const SOURCE = 'src/ux-sim/sim-world/supervisors/main-types-sealed-undo-judge-proof.ts';
const PRODUCT = 'src/kit/undo-records/proof.ts';
const GREEN_SEEDS = [1, 2, 3, 4, 5] as const; // source: src/kit/undo-records/assessment.ts
const MISSING = [
  { id: 'E1', text: 'Sealed undo record answers the E1 requirement judge row' },
  { id: 'U1', text: 'Sealed undo record answers the U1 requirement judge row' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-SEALED-UNDO-JUDGE-PROOF',
  title: 'Sealed undo records answer the judge for every missing row',
  async run(ctx) {
    const existing = openRowsProof.find(scene => scene.id === 'MAIN-TYPES-OPEN-ROW-LIST-PROOF');
    if (!existing) return simWorldFailure('shipped open-row entry is missing', 'missing-shipped-entry');
    const existingResult = await existing.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'existing-main-behavior') });
    if (!existingResult.ok) return simWorldFailure(`completed-main treatment changed: ${existingResult.diff ?? existingResult.reason ?? 'unknown'}`, 'existing-main-red');

    const repo = mkdtempSync(join(ctx.universeRoot, 'sealed-undo-repo-'));
    const stateRoot = join(ctx.universeRoot, 'sealed-undo-state');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
    const put = (path: string, text: string) => { const file = join(repo, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
    try {
      git('init', '-q');
      put(PRODUCT, 'export const fixture = true;\n');
      put('src/ux-sim/worlds/packs/supervisors/main-types-sealed-undo-judge-proof.yaml', 'schema: 1\nworld: supervisors\nscenarios:\n  - id: MAIN-TYPES-SEALED-UNDO-JUDGE-PROOF\n    module: src/ux-sim/sim-world/supervisors/main-types-sealed-undo-judge-proof.ts\n');
      put('src/ux-sim/sim-world/supervisors/main-types-sealed-undo-judge-proof.ts', 'export const scene = true;\n');
      git('add', '.');
      git('commit', '-qm', 'main contains completed rows');
      const main = git('rev-parse', 'HEAD');
      put(PRODUCT, 'export const fixture = false;\n');
      const patch = git('diff', '--full-index', '--', PRODUCT) + '\n';
      put(PRODUCT, 'export const fixture = true;\n');
      const hashes = currentHashes(repo, main, PROOF_SCENE, [PRODUCT]);
      const sceneFiles = hashes.sceneFiles;
      const rows = MISSING.map(({ id, text }) => ({
        cell: CELL,
        row: id,
        textHash: rowTextHash(text),
        scene: PROOF_SCENE,
        parts: [{ text }],
        at: '2026-12-31T00:00:00.000Z',
      }));
      const records: Measurement[] = MISSING.map(({ id, text }) => ({
        cell: CELL,
        row: id,
        part: text,
        rowHash: rowTextHash(text),
        scene: PROOF_SCENE,
        sceneFiles,
        productFiles: hashes.productFiles,
        commit: main,
        patch,
        firstRedLine: `${id} ${text}: expected sealed undo record, observed missing record`,
        greenSeeds: [...GREEN_SEEDS],
        without: 'red',
        server: 'simkit-local',
        time: '2026-12-31T00:00:00.000Z',
      }));
      writeUndoStore(stateRoot, rows, records);

      const judge = undoRowRound(stateRoot, repo, main, () => stateRoot);
      const passedScenes = new Set([PROOF_SCENE]);
      const direct = MISSING.map(({ id, text }, index) => assessRow({ cell: CELL, id, textHash: rowTextHash(text), scene: PROOF_SCENE, parts: [{ text }] }, hashes, [records[index]! ]));
      const intact = judge.receiptPartsIntact(CELL, 'E1');
      const answers = MISSING.map(({ id, text }) => ({ id, answer: judge(CELL, id, text, PROOF_SCENE, passedScenes) }));
      const evidence = MISSING.map(({ id, text }) => ({ id, evidence: judge.evidence(CELL, id, text, PROOF_SCENE, passedScenes) }));
      const missingAnswer = judge(CELL, 'C1', 'Completed main row remains unchanged', PROOF_SCENE, passedScenes);
      if (judge.count !== MISSING.length || answers.some(row => !row.answer) || evidence.some(row => !row.evidence) || direct.some(row => !row.proven) || !intact || missingAnswer !== undefined) {
        return simWorldFailure(`sealed judge answers differ: ${JSON.stringify({ count: judge.count, answers, evidence, direct, intact, missingAnswer, error: judge.error })}`, 'sealed-records-not-accepted');
      }
      ctx.recorder.event('main-types.sealed-undo-judge', {
        cell: CELL,
        missingRows: MISSING.map(row => row.id),
        sealedRecords: judge.count,
        answeredRows: answers.filter(row => row.answer).map(row => row.id),
        completedMainRowUnchanged: missingAnswer === undefined,
      });
      return { ok: true };
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  },
}];
