// 12-27: green stood still for hours. The judge asks an AI «does this scene measure this row» while the cell stands in the sign line, so one slow
// answer held every cell behind it: a round of 24 minutes signed 0 and left 350 cells. Real: the judge's round, its memory on disk, the kept
// answers. Synthetic: the landings, the reader's speed, the sign deadline.
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { runTick, type ButlerPorts, type ButlerView, type HandIn } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { tickRead } from '../../../kit/tick-clock/index.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'JUDGE-READS-OUTSIDE-ITS-SIGNING-TIME', SCENE = 'SETTLED-FORMULA-ONE';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
// The judge takes no line that several cells share, with the cell's name left out: every cell promises something else.
const THINGS: Record<string, string> = { A1: 'the lamp', A2: 'the kettle', A3: 'the ladder', A4: 'the bridge', A5: 'the garden', A6: 'the engine', Z1: 'the violin', Z2: 'the harbour', Z3: 'the window' };
const contract = (id: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${THINGS[id]} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${THINGS[id]}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${THINGS[id]}`, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A cell whose scene is still being read does not hold the cells behind it', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'judge-reads-')), text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8');
  const failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const file = 'src/kit/requirement-judge/contract-evidence.ts';

  const judge = (name: string, ids: readonly string[]) => {
    mkdirSync(join(root, name), { recursive: true });
    const signed: string[] = [], asked: string[] = [], told: string[] = [];
    const landed = ids.map((id, i) => ({ id, pr: 201 + i, head: (i + 1).toString(16).repeat(40).slice(0, 40) }));
    const cells = new Map<string, CellIn>(landed.map(({ id, pr }) => [id, { id, title: id, status: 'yellow', contract: contract(id),
      evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }]));
    const facts = new Map<number, PrFacts>(landed.map(({ id, pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const summaries = landed.flatMap(({ pr, head }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }))) as unknown as ReturnType<NonNullable<ButlerPorts['simSummaries']>>;
    let atOnce = 0, most = 0;
    /** One round over the cells `now`; `reader` decides how long an answer takes. */
    const round = async (now: readonly string[], minute: number, reader: (cell: string) => Promise<unknown>, view: Partial<ButlerView> = {}) => {
      const ports = { memory: fileMemory(join(root, name, 'state')), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: (id: string) => cells.get(id)!,
        sign: (id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); }); },
        expireHolds: () => [], post: () => null, answerHand: (hand: HandIn) => { told.push(`answered ${hand.cell}`); return 1; }, escalateHand: (hand: HandIn) => { told.push(`escalated ${hand.cell}`); return 1; }, simSourceAt: () => text, simSummaries: () => summaries, doorHoldMs: 0,
        judgeCriterion: async (input: BoardJudgmentInput): Promise<SplitJudgment> => {
          most = Math.max(most, ++atOnce); asked.push(input.cellId);
          try { await reader(input.cellId); return await quotingReader(input); } finally { atOnce--; }
        } } satisfies ButlerPorts;
      return runTick({ now: new Date(Date.UTC(2026, 11, 27, 9, minute)), version: '9.9.9', cells: now.map(id => cells.get(id)!), prFacts: facts, holds: [], blocks: [], hands: [], ...view }, ports);
    };
    return { round, signed, asked, told, most: () => most };
  };
  const quick = async (): Promise<void> => {};

  // Six cells whose reader is slow stand in front of three with a quick one. The slow answers come only after the three are signed.
  const slow = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'], ready = ['Z1', 'Z2', 'Z3'];
  const line = judge('line', [...slow, ...ready]);
  const first = await line.round([...slow, ...ready], 0, async id => {
    if (!slow.includes(id)) return;
    // the wait: slower than the signing of the three others; it gives up after 3 s, so that a standing line ends as a finding
    for (let i = 0; i < 300 && !ready.every(r => line.signed.includes(r)); i++) await new Promise(go => { setTimeout(go, 10); });
  });
  want(`the three quick cells are signed before the six slow ones (${[...first.signRefused, ...first.notSigned].map(x => x.why)[0] ?? ''})`, ready, line.signed.slice(0, 3).sort());
  want('the slow cells are signed in the same round, after their answers', [...slow, ...ready], [...line.signed].sort());
  want('the round says how many it read', { asked: 9, finished: 9, waiting: 0 }, first.readings);

  // A cell with kept answers signs without the reader while the one in front is being read. A hand that waits for the slow cell hears of its sign.
  await judge('earlier', ['Z1']).round(['Z1'], 0, quick);
  const kept = judge('kept', ['A1', 'Z1']);
  const answers = (name: string) => join(fileMemory(join(root, name, 'state')).root, 'scene-row-reviews');
  cpSync(answers('earlier'), answers('kept'), { recursive: true }); // the answers an earlier round kept
  await kept.round(['A1', 'Z1'], 10, async () => {
    for (let i = 0; i < 300 && !kept.signed.includes('Z1'); i++) await new Promise(go => { setTimeout(go, 10); }); // the wait: as above
  }, { hands: [{ id: 7, rootId: 7, sender: 'TC', receiver: 'JUD', blockedSeat: 'TC', cell: 'A1', reason: 'Is it green?', refs: [], createdAtMs: Date.UTC(2026, 11, 27, 9), body: 'Is A1 green?' }] });
  want('kept answers are used, the slow cell alone is read', [['Z1', 'A1'], ['A1']], [kept.signed, [...new Set(kept.asked)]]);
  want('the hand hears of the sign, not of a failure', ['answered A1'], kept.told);

  // The number of cells read at the same time follows the policy.
  const few = judge('few', slow);
  await withPolicies({ scene_reads_at_once: 2 }, () => few.round(slow, 0, () => new Promise(go => { setTimeout(go, 5); }))); // the wait: long enough for the others to queue
  want('at most two cells are read at the same time', [2, 6], [few.most(), few.signed.length]);

  // The sign time ends while one reader hangs: the round ends, the cell is not refused, and the next round signs it.
  const cut = judge('cut', ['A1', 'Z1']);
  const ended = await cut.round(['A1', 'Z1'], 0, id => id === 'A1' ? tickRead(Infinity, () => new Promise(() => {})) : quick(), { signDeadlineMs: Date.now() + 1_500 });
  want('a hanging reader costs only its own cell', [['Z1'], []], [[...cut.signed], ended.signRefused.map(x => x.cell)]);
  want('the round tells that one is still being read', 1, ended.readings?.waiting);
  await cut.round(['A1'], 10, quick);
  want('the next round signs it', ['Z1', 'A1'], cut.signed);

  ctx.recorder.event('judge-reads-aside', { first: line.signed, few: few.most(), cut: cut.signed });
  return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
} }];
