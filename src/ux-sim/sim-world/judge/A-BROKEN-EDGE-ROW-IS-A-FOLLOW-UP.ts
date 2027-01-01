// 12-31: 55 of 122 ordinary cells whose scene was run and read by two conversations did not sign, for one review that called a row broken: at the edge only, on older code, or
// because the code it was shown did not prove the row. Real: the store, the judge's round, the record of the review, its measuring in git, the grid's round and book.
// Synthetic: the landing, the runs, the answers of the readers and of the review.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cellReviewHistory, measureCellReviewInput } from '../../../kit/requirement-judge/contract-review.js';
import { bindPlannedScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import { askedAgain, reviewWaits } from '../../../kit/grid/cell-reviews.js';
import { runGreenVerify, type DoorSaid } from '../../../kit/grid/green-verify.js';
import { appendRefusalCache } from '../../../kit/judge-refusal-cache/index.js';
import { judgeCellInput } from '../../../release-loop/checklist.js';
import { contractHash, openHoles, readProofRecords } from '../../../kit/cell-proof/index.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';

const OLDER = '2026-12-25T05:00:00.000Z', NEWER = '2026-12-25T07:00:00.000Z', EDGE = 'A second approval in the same minute is not looked at.', CORE = 'The approval is dropped when it comes first.', UNSEEN = '제공된 코드만으로는 이 행을 입증하지 못한다.';
const proof = { kind: 'sim', ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' } as const;
/** The promise of the cell in the shared scene. */
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: 'The approval keeps the evidence', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'A missing item stops the approval', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'An approval arrives at the shipped entry', proof }] };
interface Said { broken?: Record<string, string>; at?: string; saw?: boolean; oldCode?: boolean; oldRows?: boolean; core?: string[]; still?: boolean }

const run: SimWorldScenario['run'] = async ctx => withSceneProofs(async ({ example, want, rows, at: { main } }) => {
  /** One record of `eln self review --cell` on this main, before the first round of the judge. */
  const reviewed = (name: string, o: Said) => (state: string): void => {
    const cell = `CELL-${name.toUpperCase()}`, repo = join(state, '../repo');
    const seen = measureCellReviewInput(cell, main, repo, state, { row: judgeCellInput({ id: cell, title: cell, status: 'yellow', contract, evidence: '#101' } as never), history: cellReviewHistory(repo, main) });
    const record = { cell, mainCommit: main, landings: seen.landings, rowsHash: o.oldRows ? 'other' : seen.rowsHash, codeHash: o.oldCode ? 'other' : seen.codeHash, reviewer: 'reader', reviewed: true, verdict: 'warn',
      oldFindings: o.still ? [{ id: '101:a', answer: { number: 1, status: 'still there' } }] : [], newCoreFindings: o.core ?? [], reviewedAt: Date.parse(o.at ?? OLDER), ...(o.saw ? { sceneShown: OLDER } : {}),
      rowAnswers: ['C1', 'E1', 'U1'].map(id => ({ id, file: seen.files[0]!.path, line: 1, ...(o.broken?.[id] ? { status: 'broken', reason: o.broken[id] } : { status: 'kept' }) })) };
    mkdirSync(join(state, 'review-results'), { recursive: true }); writeFileSync(join(state, 'review-results', `cell-${cell}-${main.slice(0, 12)}.json`), JSON.stringify(record));
  };
  const ASKS = /ask again with the scene on code [0-9a-f]{12}/u;
  const signs = async (name: string, o: Said, holes: string[], more = {}): Promise<void> => {
    const r = await example(name, { prepare: reviewed(name, o), ...more });
    want(`${name}: signed, and the gap stands at the cell`, r.status === 'green' && !r.added.length && JSON.stringify(r.holes) === JSON.stringify(holes) && holes.every(h => r.evidence?.includes(h.slice(4))), { status: r.status, why: r.why, holes: r.holes, evidence: r.evidence });
  };
  const holds = async (name: string, o: Said, asks: boolean, more = {}): Promise<void> => {
    const r = await example(name, { prepare: reviewed(name, o), ...more });
    want(`${name}: ${asks ? 'waits and is asked again with the scene' : 'holds and is not asked again'}`, r.status === 'yellow' && r.signed === 0 && !r.holes.length && r.why.some(w => w.startsWith('Complete review_core')) && r.why.some(w => ASKS.test(w)) === asks, { status: r.status, why: r.why, holes: r.holes });
  };
  // Only rows at the edge.
  await signs('edge', { broken: { E1: EDGE } }, [`E1: ${EDGE}`]);
  await signs('test-event', { broken: { E1: EDGE, U1: 'The event comes from the scene itself.' } }, [`E1: ${EDGE}`, 'U1: The event comes from the scene itself.']);
  await signs('edge-after-the-scene', { broken: { E1: EDGE }, at: NEWER, saw: true }, [`E1: ${EDGE}`]);
  const twice = 'E1 is not checked when two approvals arrive';
  await signs('the-same-gap-once', { broken: { E1: twice } }, [`E1: ${twice}`], { readers: [rows({ E1: 'edge' }), rows()] });
  await holds('edge-newer-than-the-proof', { broken: { E1: EDGE }, at: NEWER }, true);
  await holds('edge-about-a-hidden-word', { broken: { E1: 'The secret is printed when the second approval comes.' } }, false);
  await holds('edge-and-an-old-finding', { broken: { E1: EDGE }, still: true }, false);
  await holds('edge-and-a-core-finding', { broken: { E1: EDGE }, core: [CORE] }, false);
  await holds('edge-of-another-promise', { broken: { E1: EDGE }, oldRows: true }, false);
  // A core row.
  await holds('core-same-code', { broken: { C1: CORE } }, false);
  await holds('core-older-code', { broken: { C1: CORE }, oldCode: true }, true);
  await holds('core-older-code-seen', { broken: { C1: CORE }, oldCode: true, saw: true }, true);
  await holds('core-not-shown', { broken: { C1: UNSEEN, E1: EDGE } }, true);
  await holds('core-not-shown-although-seen', { broken: { C1: UNSEEN }, saw: true }, false);
  await holds('an-old-finding-on-older-code', { broken: { C1: CORE }, oldCode: true, still: true }, false);

  // The grid asks once for each state of the code, although it asked for the ordinary review of the day already.
  const root = mkdtempSync(join(ctx.universeRoot, 'asked-again-')), asked: string[] = [], open = new Map<string, () => DoorSaid>();
  let now = Date.parse(OLDER);
  const say = (on: string): void => { appendRefusalCache(join(root, 'loop-agents/judge-butler'), { cell: 'ONE', key: `k${on}${now}`, parts: { head: '', receipt: '', scene: '', contract: '' }, why: `Complete review_core — missing r1 core review clear on #101@abc (${on ? `ask again with the scene on code ${on} / ` : ''}broken row C1: ${CORE})`, at: new Date(now).toISOString() }); };
  const round = async (): Promise<void> => {
    await runGreenVerify(root, { now: () => now, cells: () => [{ cell: 'ONE', promise: 'p', organ: 'src/kit', landings: '101', state: { state: 'accepted', at: OLDER, note: '', scenes: [], mark: '' } }], elsewhere: () => [], hosts: () => [], prove: () => { throw new Error('nothing to prove'); }, read: () => { throw new Error('nothing to read'); }, said: (id: string) => open.get(id)!(), record: () => [],
      reviews: { waits: () => reviewWaits({ root, board: [{ id: 'ONE', status: 'yellow', evidence: '#101', contract }], held: () => false }), again: askedAgain(root), open: (id: string, cell: string) => { asked.push(cell); open.set(id, () => ({ lines: [{ reviewed: true, clear: false, reasons: ['broken'] }] })); } } } as never,
      { doors: 1, cells: 20, readers: 0, reviews: 6, attempts: 3, doorMs: 7_200_000, cellMs: 900_000, readMs: 1_800_000, asideMs: 86_400_000 });
    now += 300_000;
  };
  const four = async (): Promise<number> => { const before = asked.length; for (let i = 0; i < 4; i++) await round(); return asked.length - before; };
  say(''); const plain = await four(); say('aaaaaaaaaaaa'); const first = await four(); say('bbbbbbbbbbbb'); const second = await four(); say(''); const after = await four();
  want('one review of the day, one for each state of the code, none after the answer', JSON.stringify([plain, first, second, after]) === '[1,1,1,0]', [plain, first, second, after]);
  ctx.recorder.event('judge.rows-left', { asked: asked.length, hash: contractHash(bindPlannedScenes(contract, 'ONE')).slice(0, 12), holes: openHoles(readProofRecords(root)).length });
})(ctx);

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-BROKEN-EDGE-ROW-IS-A-FOLLOW-UP', title: 'A row that one review calls broken at the edge stays at the cell as a follow-up, a core row holds', run }];
