import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { cellProofRound, contractHash, proofHashes, proofHolds, promiseScenes, type CellProof, type ProveAsk, type SceneResult } from '../../../kit/cell-proof/index.js';
import { recordCellProofs, type ReadingIn } from '../../../kit/cell-proof/door.js';
import { breakProposalCurrent, proveAsk, proveCell, sensitiveContract, validateBreaks } from '../../../kit/cell-proof/prove.js';
import type { SceneRun } from '../../../kit/undo-records/measure.js';
import type { SimWorldScenario } from '../types.js';
import { readPrepareBook, runGreenPrepare, type PrepareCell } from '../../../kit/grid/green-prepare.js';
import { runGreenVerify, type VerifyCell } from '../../../kit/grid/green-verify.js';
import { verifyCells } from '../../../kit/grid/green-verify-live.js';

const ID = 'GREEN-PROOF-BY-A-BROKEN-PART', REF = 'green-grid/GREEN-PROOF-BY-A-BROKEN-PART';
const PRODUCT = 'src/kit/proof-product.ts', SCENE = 'src/ux-sim/sim-world/green-grid/GREEN-PROOF-BY-A-BROKEN-PART.ts', PACK = 'src/ux-sim/worlds/packs/green-grid/GREEN-PROOF-BY-A-BROKEN-PART.yaml';
const PR = 7001; // not-policy: synthetic landing identity for this scene
const proof = { kind: 'sim' as const, ref: REF, status: 'exists' as const };
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'green-grid', status: 'exists' },
  core: [{ id: 'C1', claim: 'The product behavior stays true', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'The assertion names the broken behavior', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'The synthetic promise event is observed', proof }] };

const run = (checkout: string, _scene: string, events = true): SceneRun => {
  const text = readFileSync(join(checkout, PRODUCT), 'utf8'), green = text.includes('export const behavior = true;');
  return { status: green ? 'green' : 'red', firstRedLine: green ? '' : 'BROKEN C1 expected true, observed false', runId: green ? 'green-run' : 'broken-run', numbers: {}, ...(events ? { events: ['U1'] } : {}) };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A scene-only landing is proved by breaking a reachable product line', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'broken-part-')), repo = join(root, 'repo'), hq = join(root, 'hq'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(String(r.stderr ?? 'git failed')); return String(r.stdout ?? '').trim(); };
  const put = (file: string, text: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
  git('init', '-q');
  put(PRODUCT, 'export const behavior = false;\n// true\n// break-me-comment\n');
  put(SCENE, `import { behavior } from '../../../kit/proof-product.js';\nexport const scene = () => behavior;\n`);
  put(PACK, `schema: 1\nworld: green-grid\nscenarios:\n  - id: ${ID}\n    module: ${SCENE}\n`);
  git('add', '.'); git('commit', '-qm', 'before'); const parent = git('rev-parse', 'HEAD');
  put(PRODUCT, 'export const behavior = true;\n// true\n// break-me-comment\n');
  git('add', '.'); git('commit', '-qm', 'scene-only landing (#7001)'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
  const breaks = [{ file: PRODUCT, from: 'export const behavior = true;', to: 'export const behavior = false;' }];
  const proposal = { promise: contractHash(contract), main, sceneFiles: proofHashes(repo, main, [REF], []).sceneFiles, breaks, mainText: { [PRODUCT]: git('rev-parse', `${main}:${PRODUCT}`) }, at: 0 };
  for (let n = 0; n < 3; n++) { put(`notes-${n}.txt`, `main moved ${n}\n`); git('add', '.'); git('commit', '-qm', `unrelated main move ${n}`); }
  const movedMain = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', movedMain);
  assert.equal(breakProposalCurrent(repo, movedMain, [REF], proposal), true, 'main movement alone must not kill a proposal');
  put(PRODUCT, 'export const behavior = false;\n// true\n// break-me-comment\n'); git('add', PRODUCT); git('commit', '-qm', 'product changed after proposal'); const changedMain = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', changedMain);
  assert.equal(breakProposalCurrent(repo, changedMain, [REF], proposal), false, 'a changed broken file must ask again');
  git('reset', '--hard', main); git('update-ref', 'refs/remotes/origin/main', main);
  // The real prepare and verify rounds use a fake ordinary proposer, fake server and
  // two fake reader answers. A missing proposal never reaches the server.
  const roundRoot = join(root, 'round'), prepCell: PrepareCell = { cell: ID, promise: proposal.promise, organ: '', need: 'measure', why: 'scene-only landing', mark: 'scene-mark', product: false };
  let starts = 0;
  const preparePorts = { now: () => 0, cells: () => [prepCell], elsewhere: () => [], does: ['measure'] as const, others: [] as const,
    start: () => { starts++; }, said: () => ({ answers: [{ cell: ID, proposal }] }) };
  await runGreenPrepare(roundRoot, preparePorts, { places: 1, cells: 10, turns: 2, bundleMs: 1000, resultMs: 1000 });
  await runGreenPrepare(roundRoot, preparePorts, { places: 1, cells: 10, turns: 2, bundleMs: 1000, resultMs: 1000 });
  assert.equal(starts, 1); assert.equal(readPrepareBook(roundRoot).proposals[ID]?.breaks.length, 1);
  let phase = 0, serverLines: unknown[] = [], readerLines: unknown[] = [], serverCalls = 0, readerCalls = 0;
  const board = [{ id: ID, status: 'yellow', evidence: '#7001', contract }];
  const view = { scenes: new Set([REF]), ids: new Set([ID]), named: new Map<string, number[]>(), round: {} as never, of: () => ({ contract, prs: [PR], state: phase < 1 ? { state: 'none' as const } : phase < 2 ? { state: 'waits' as const, why: 'proof needs readers', next: 'read' as const } : { state: 'accepted' as const, at: '', note: '', scenes: [REF], mark: '' } }) };
  const verifyRoundCells = (): VerifyCell[] => verifyCells({ board, repo, main, stampRoot: join(roundRoot, 'stamps'), organ: () => '', loans: [], proposals: readPrepareBook(roundRoot).proposals, view });
  const verifyPorts = { now: () => 0, cells: verifyRoundCells, elsewhere: () => [], hosts: () => ['fake-server'],
    prove: () => { serverCalls++; assert.equal(readPrepareBook(roundRoot).proposals[ID]?.breaks.length, 1); phase = 1; serverLines = [{ cell: ID, outcome: 'proved', kind: 'proof' }]; },
    read: () => { readerCalls++; readerLines = [{ cell: ID, kind: 'reading', readers: [{ conversation: 'reader-1' }, { conversation: 'reader-2' }] }]; },
    said: () => serverLines.length ? { lines: serverLines.splice(0) } : readerLines.length ? { lines: readerLines.splice(0) } : { lines: [] },
    record: (lines: readonly unknown[]) => { if ((lines[0] as { kind?: string })?.kind === 'reading') phase = 2; return lines.map((l: unknown) => ({ cell: String((l as { cell?: string }).cell), kind: String((l as { kind?: string }).kind), stored: true as const, outcome: 'enough' })); } };
  await runGreenVerify(roundRoot, verifyPorts, { doors: 1, cells: 1, readers: 1, attempts: 2, doorMs: 1000, cellMs: 1000, readMs: 1000, asideMs: 10_000 });
  await runGreenVerify(roundRoot, verifyPorts, { doors: 1, cells: 1, readers: 1, attempts: 2, doorMs: 1000, cellMs: 1000, readMs: 1000, asideMs: 10_000 });
  await runGreenVerify(roundRoot, verifyPorts, { doors: 1, cells: 1, readers: 1, attempts: 2, doorMs: 1000, cellMs: 1000, readMs: 1000, asideMs: 10_000 });
  await runGreenVerify(roundRoot, verifyPorts, { doors: 1, cells: 1, readers: 1, attempts: 2, doorMs: 1000, cellMs: 1000, readMs: 1000, asideMs: 10_000 });
  assert.equal(serverCalls, 1); assert.equal(readerCalls, 1); assert.equal(verifyRoundCells()[0]?.state.state, 'accepted');
  const ask: ProveAsk = { v: 1, cell: ID, version: '0.4.30', contractHash: contractHash(contract), pr: PR, commit: main, parent, main, scenes: [REF], reverted: [], kept: [], breaks, syntheticRows: ['U1'] };
  assert.equal(validateBreaks(repo, ask), null, `valid break refused: ${validateBreaks(repo, ask)}`);
  let clock = 0;
  const measure = (a: ProveAsk, events = true): CellProof => proveCell(a, { repo, run: checkout => run(checkout, REF, events), now: () => (clock += 100), wallMs: 60_000, host: 'scene-server' }); // not-policy: synthetic wall clock
  const proved = measure(ask);
  assert.equal(proved.outcome, 'proved', `proof outcome ${proved.outcome}: ${proved.cause}`); assert.equal(proofHolds(proved), true); assert.equal(proved.without[0]?.line, 'BROKEN C1 expected true, observed false');
  const ports = { repo, root: hq, now: () => new Date('2026-12-27T00:00:00.000Z'), cell: (id: string) => id === ID ? { id, contract } : undefined,
    register: () => {}, onBoard: () => true };
  assert.deepEqual(recordCellProofs([proved], ports), [{ cell: ID, kind: 'proof', stored: true, outcome: 'proved' }]);

  const noEvent = measure(ask, false); assert.equal(proofHolds(noEvent), true); assert.equal(recordCellProofs([noEvent], { ...ports, root: join(root, 'no-event') })[0]?.stored, true);
  const dull = proveCell(ask, { repo, run: checkout => ({ ...run(checkout, REF), status: 'green', firstRedLine: '' }), now: () => (clock += 100), wallMs: 60_000, host: 'scene-server' });
  assert.equal(dull.outcome, 'scene-does-not-measure'); const dullStored = recordCellProofs([dull], { ...ports, root: join(root, 'dull') })[0]; assert.equal(dullStored?.stored && dullStored.outcome, 'scene-does-not-measure');

  assert.match(validateBreaks(repo, { ...ask, breaks: [{ ...breaks[0]!, from: 'true', to: 'false' }] })!, /exactly once/u);
  assert.match(validateBreaks(repo, { ...ask, breaks: [{ file: PRODUCT, from: '// break-me-comment', to: '// changed' }] })!, /does not change product behaviour/u);
  assert.match(validateBreaks(repo, { ...ask, breaks: [{ file: 'src/kit/unreached.ts', from: 'never', to: 'now' }] })!, /does not reach/u);
  const sensitive: GoalContract = { ...contract, core: [{ ...contract.core[0]!, claim: 'Customer data remains protected' }] };
  assert.equal(sensitiveContract(sensitive), true); assert.equal(proveAsk({ id: ID, contract: sensitive, breaks }, '0.4.30', [PR], repo, main, () => SCENE), 'sensitive promises keep the trace or person road'); assert.equal(validateBreaks(repo, { ...ask, breaks }), null);
  // A later scene-only landing is still askable once the reader has supplied a validated break.
  put(SCENE, `import { behavior } from '../../../kit/proof-product.js';\nexport const scene = () => behavior;\nexport const sceneOnlyChange = true;\n`);
  git('add', '.'); git('commit', '-qm', 'scene-only follow-up (#7002)'); const sceneOnlyMain = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', sceneOnlyMain);
  const generated = proveAsk({ id: ID, contract, breaks }, '0.4.30', [7002], repo, sceneOnlyMain, () => SCENE);
  if (typeof generated === 'string') throw new Error(`scene-only break ask was refused: ${generated}`); assert.deepEqual(generated.reverted, []);
  const sceneOnlyProof = measure(generated); assert.equal(sceneOnlyProof.outcome, 'proved'); assert.equal(sceneOnlyProof.without[0]?.line, 'BROKEN C1 expected true, observed false');

  const oldAsk: ProveAsk = { ...ask, reverted: [PRODUCT], breaks: undefined, syntheticRows: undefined };
  const old = measure(oldAsk); assert.equal(old.outcome, 'proved'); assert.equal(proofHolds(old), true);
  assert.equal(JSON.stringify((await import('../../../kit/cell-proof/index.js')).askHash(oldAsk)), JSON.stringify((await import('../../../kit/cell-proof/index.js')).askHash({ ...oldAsk, syntheticRows: ['U1'] })));

  const line = "import { behavior } from '../../../kit/proof-product.js';";
  const rows = ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line, hole: 'none' as const, text: '' }));
  const reading: ReadingIn = { kind: 'reading', cell: ID, contractHash: contractHash(contract), proofCommit: proved.commit,
    readers: [{ brain: 'codex', conversation: 'reader-1', goal: { covers: 'whole' as const, text: '' }, rows }, { brain: 'claude', conversation: 'reader-2', goal: { covers: 'whole' as const, text: '' }, rows }] };
  assert.deepEqual(recordCellProofs([reading], ports), [{ cell: ID, kind: 'reading', stored: true, outcome: 'enough', fu: [] }]);
  const state = cellProofRound(repo, main, () => hq)(ID, contract, [PR], () => false);
  assert.equal(state.state, 'accepted');
  ctx.recorder.event('green-proof-by-a-broken-part', { c1: proved.without[0]?.line, c2: dull.outcome, c3: noEvent.outcome, e1: true, e2: true, e3: true, u1: true });
  return { ok: true };
} }];
