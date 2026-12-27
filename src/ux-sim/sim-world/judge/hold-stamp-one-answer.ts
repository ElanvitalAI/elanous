import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { addHold, expireDue, readHolds } from '../../../hold-ledger/hold-ledger.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'HOLD-STAMP-ONE-ANSWER';
const SCENE_ID = 'HOLD-ENDS-WHEN-STAMPED';
const SCENE = `judge/${SCENE_ID}`;
const PRODUCT = 'src/kit/example.ts';
const TEST = 'src/kit/example.test.ts';
const SOURCE = `src/ux-sim/sim-world/judge/${SCENE_ID}.ts`;
const PACK = `src/ux-sim/worlds/packs/judge/${SCENE_ID}.yaml`;
const now = new Date('2026-12-25T00:00:00.000Z');
const proof = { kind: 'sim', ref: SCENE, status: 'exists' } as const;
const labels: Record<string, string> = {
  'CELL-C1': 'the first check',
  'CELL-E1-PARTS': 'the second check',
  'CELL-E1-SEC': 'the third check',
  'CELL-U1': 'the fourth check',
};
const contractFor = (cell: string) => ({
  contract: 'goal-contract@1',
  sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C1', claim: `The ${labels[cell]} result remains available`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `An absent ${labels[cell]} result waits`, expect: 'fixed', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `The ${labels[cell]} result arrives`, proof }],
}) as const;
const textsFor = (cell: string) => {
  const c = contractFor(cell);
  return { C1: c.core[0].claim, E1: c.edges[0].case, U1: `test: ${c.universe[0].event}` };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'Ending a hold by stamps and signing a cell ask one function whether every row is proven',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'one-answer');
    const repo = join(root, 'repo');
    const state = join(root, 'state');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => {
      const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]);
      if (r.status !== 0) throw Error(r.stderr);
      return r.stdout.trim();
    };
    const put = (path: string, data: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), data);
    };

    git('init', '-q');
    put(PACK, `schema: 1\nworld: judge\nscenarios:\n  - id: ${SCENE_ID}\n    module: ${SOURCE}\n`);
    put(SOURCE, 'export const measured = true;\n');
    put(PRODUCT, 'export const result = true;\n');
    put(TEST, 'test("result", () => expect(true).toBe(true));\n');
    git('add', '.');
    git('commit', '-qm', 'Landing');
    const landing = git('rev-parse', 'HEAD');
    put(PRODUCT, 'export const result = Boolean(1);\n');
    git('add', '.');
    git('commit', '-qm', 'Rewrite on main');
    const main = git('rev-parse', 'HEAD');

    const hashes = currentHashes(repo, main, SCENE, [PRODUCT]);
    const mkRows = (cell: string, partSuffix = ''): RowParts[] =>
      Object.entries(textsFor(cell)).map(([row, text]) => ({
        cell,
        row,
        textHash: rowTextHash(text),
        scene: SCENE,
        parts: [{ text: `${row} result${partSuffix}` }],
        at: now.toISOString(),
      }));
    const mkRecords = (rs: RowParts[], h = hashes): Measurement[] =>
      rs.flatMap(row => row.parts.map(part => ({
        cell: row.cell,
        row: row.row,
        part: part.text,
        rowHash: row.textHash,
        scene: SCENE,
        ...h,
        commit: main,
        patch: `--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -1 +1 @@\n-export const result = Boolean(1);\n+export const result = false;\n`,
        firstRedLine: `${row.row} ${part.text} expected true observed false`,
        greenSeeds: [1, 2, 3, 4, 5],
        without: 'red',
        server: 'sim',
        time: now.toISOString(),
      })));

    // 1. C1: all rows proven -> both signing and ending a stamped hold succeed together.
    const c1Rows = mkRows('CELL-C1');
    const e1RowsLatest = mkRows('CELL-E1-PARTS');
    // 2. E1: receiptPartsIntact is false (an earlier RowParts for C1 had a second part that was dropped in the latest RowParts).
    const e1RowsInitial: RowParts[] = [
      { cell: 'CELL-E1-PARTS', row: 'C1', textHash: rowTextHash(textsFor('CELL-E1-PARTS').C1), scene: SCENE, parts: [{ text: 'C1 result' }, { text: 'C1 extra' }], at: now.toISOString() },
    ];
    // 3. E1 (security4): PR touches a security4 path (recordEligible is false).
    const e1SecRows = mkRows('CELL-E1-SEC');
    // 4. U1: all rows initially recorded on `main`, then `main` advances on PRODUCT so records are no longer fresh.
    const u1Rows = mkRows('CELL-U1');

    writeUndoStore(state, [...c1Rows, ...e1RowsInitial, ...e1SecRows, ...u1Rows], mkRecords([...c1Rows, ...e1RowsInitial, ...e1RowsLatest.slice(1), ...e1SecRows, ...u1Rows]));
    // Drop the second part in the latest RowParts for CELL-E1-PARTS, while keeping valid Measurements for all 3 rows.
    writeUndoStore(state, e1RowsLatest, []);

    const options = { now, fact: null };
    const holdC1 = addHold(state, { cells: ['CELL-C1'], reason: 'Wait for evidence', unlock: 'stamped', owner: 'OP', by: 'OP', ttlMs: 3600000 }, options);
    const holdE1Parts = addHold(state, { cells: ['CELL-E1-PARTS'], reason: 'Wait for evidence', unlock: 'stamped', owner: 'OP', by: 'OP', ttlMs: 3600000 }, options);
    const holdE1Sec = addHold(state, { cells: ['CELL-E1-SEC'], reason: 'Wait for evidence', unlock: 'stamped', owner: 'OP', by: 'OP', ttlMs: 3600000 }, options);
    const holdU1 = addHold(state, { cells: ['CELL-U1'], reason: 'Wait for evidence', unlock: 'stamped', owner: 'OP', by: 'OP', ttlMs: 3600000 }, options);

    const makeFact = (pr: number, cellId: string, files: string[]): PrFacts => ({
      pr,
      merged: true,
      landedHead: landing,
      files,
      securityFindings: [],
      securityPostLand: true,
      reviewCoreClear: true,
      securityClear: true,
      receipt: { pr, head: landing, measuredOn: main, servers: ['first', 'second'], scenes: [SCENE], tests: [TEST], dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [TEST], grade: 'L2' },
      mainReceiptProof: {
        pr,
        head: landing,
        landing,
        measuredOn: main,
        ancestor: true,
        reverted: false,
        files: [
          { path: PRODUCT, currentPath: PRODUCT, exists: true, added: true, test: false, lostAssertions: [], retainedLines: 0, replacements: [], lostLines: [{ line: 1, text: 'export const result = true;' }] },
          { path: TEST, currentPath: TEST, exists: true, added: true, test: true, lostAssertions: [], retainedLines: 1, replacements: [], lostLines: [] },
        ],
      },
      binding: { declared: [cellId], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
    } as unknown as PrFacts);

    const cells: CellIn[] = [
      { id: 'CELL-C1', title: 'CELL-C1', status: 'yellow', contract: contractFor('CELL-C1') as unknown as CellIn['contract'], evidence: '#101\nE4 sim 층 — sim-scene-judge/101 · 칸 CELL-C1 · rc 0' },
      { id: 'CELL-E1-PARTS', title: 'CELL-E1-PARTS', status: 'yellow', contract: contractFor('CELL-E1-PARTS') as unknown as CellIn['contract'], evidence: '#102\nE4 sim 층 — sim-scene-judge/102 · 칸 CELL-E1-PARTS · rc 0' },
      { id: 'CELL-E1-SEC', title: 'CELL-E1-SEC', status: 'yellow', contract: contractFor('CELL-E1-SEC') as unknown as CellIn['contract'], evidence: '#103\nE4 sim 층 — sim-scene-judge/103 · 칸 CELL-E1-SEC · rc 0' },
      { id: 'CELL-U1', title: 'CELL-U1', status: 'yellow', contract: contractFor('CELL-U1') as unknown as CellIn['contract'], evidence: '#104\nE4 sim 층 — sim-scene-judge/104 · 칸 CELL-U1 · rc 0' },
    ];
    const facts = new Map<number, PrFacts>([
      [101, makeFact(101, 'CELL-C1', [PRODUCT, TEST, 'src/judge-butler/body.ts'])],
      [102, makeFact(102, 'CELL-E1-PARTS', [PRODUCT, TEST, 'src/judge-butler/body.ts'])],
      [103, makeFact(103, 'CELL-E1-SEC', [PRODUCT, TEST, 'src/judge-butler/body.ts', 'src/members/member-client.ts'])],
      [104, makeFact(104, 'CELL-U1', [PRODUCT, TEST, 'src/judge-butler/body.ts'])],
    ]);
    const summaries = [101, 102, 103, 104].flatMap(pr => [1, 2, 3, 4, 5].map(seed => ({
      runId: `${pr}-${landing.slice(0, 12)}-s${seed}-${SCENE_ID}`,
      summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'judge', scenario: SCENE_ID, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) },
    })));

    const signed = new Set<string>();
    let currentMain = main;
    const ports = {
      memory: fileMemory(state),
      cellReviewContext: { stateRoot: state, repo, get main() { return currentMain; } },
      merged: new Set(facts.keys()),
      readCell: (id: string) => cells.find(c => c.id === id) ?? null,
      freshFacts: () => facts,
      sceneWorlds: (world: string) => world === 'judge' ? new Set([SCENE_ID]) : undefined,
      sign: (id: string, evidence: string, _exp: unknown, _by: unknown, commit: (write: () => void) => void) => commit(() => {
        signed.add(id);
        const idx = cells.findIndex(c => c.id === id);
        if (idx >= 0) cells[idx] = { ...cells[idx]!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn;
      }),
      expireHolds: (by: string, unlockFacts: Parameters<typeof expireDue>[1]['unlockFacts']) => expireDue(state, { by, unlockFacts }, options),
      post: () => null,
      answerHand: () => null,
      escalateHand: () => null,
      simSummaries: () => summaries,
      simSourceAt: gitSceneSourceAt(repo),
      judgeCriterion: quotingReader,
    } as unknown as ButlerPorts;

    const failures: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };

    // Advance main so CELL-U1's records (measured on `main`) are no longer fresh at this round,
    // while CELL-C1/E1 are tested with `currentMain = main` first, OR test U1 on a second tick after advancing main!
    // Run tick 1 on `main` for C1 and E1 (holdU1 is added after tick 1, or let's test U1 on tick 2).
    // Keep holdU1 out of tick 1 by adding it only after advancing main!
    await withPolicies({}, () => runTick({ now, version: 'test', cells: cells.slice(0, 3), prFacts: facts, holds: readHolds(state, now).filter(h => h.id !== holdU1.id), blocks: [], hands: [] }, ports));

    check('C1 stamped hold lifted when every row is proven', 'lifted', readHolds(state, now).find(h => h.id === holdC1.id)?.state);
    // Once the hold is lifted, the next tick signs CELL-C1 (while E1 holds remain active and unsigned).
    const report2 = await withPolicies({}, () => runTick({ now, version: 'test', cells: cells.slice(0, 3), prFacts: facts, holds: readHolds(state, now).filter(h => h.id !== holdU1.id), blocks: [], hands: [] }, ports));
    check('C1 cell signed when every row is proven', true, signed.has('CELL-C1') && report2.signed.includes('CELL-C1'));
    check('E1 dropped-part record refused by signature', false, signed.has('CELL-E1-PARTS'));
    check('E1 dropped-part record never ends hold', 'active', readHolds(state, now).find(h => h.id === holdE1Parts.id)?.state);
    check('E1 security4 record refused by signature', false, signed.has('CELL-E1-SEC'));
    check('E1 security4 record never ends hold', 'active', readHolds(state, now).find(h => h.id === holdE1Sec.id)?.state);

    // U1: advance main so CELL-U1's records are no longer fresh at the round that sweeps the holds.
    put(PRODUCT, 'export const result = Boolean(2);\n');
    git('add', '.');
    git('commit', '-qm', 'Advance main');
    currentMain = git('rev-parse', 'HEAD');

    await withPolicies({}, () => runTick({ now, version: 'test', cells: [cells[3]!], prFacts: facts, holds: readHolds(state, now).filter(h => h.id === holdU1.id), blocks: [], hands: [] }, ports));
    check('U1 stale record keeps hold active', 'active', readHolds(state, now).find(h => h.id === holdU1.id)?.state);
    check('U1 stale record does not sign cell', false, signed.has('CELL-U1'));

    ctx.recorder.event('hold-stamp-one-answer', { failures });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
