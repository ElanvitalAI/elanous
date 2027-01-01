// 12-27: green stood still for hours. The judge asks an AI «does this scene measure this row» while the cell stands in the sign line, so one slow
// answer held every cell behind it: a round of 24 minutes signed 0 and left 350 cells. Real: the judge's round, its memory on disk, the kept
// answers. Synthetic: the landings, the reader's speed, the sign deadline.
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type HandIn } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { BoardJudgmentInput, SplitJudgment } from '../../../kit/requirement-judge/index.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { withSceneProofs } from './GREEN-BY-SCENE-PROOF.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { appendRefusalCache, refusalKey } from '../../../kit/judge-refusal-cache/index.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'JUDGE-SIGNS-BEFORE-IT-READS', SCENE = 'SETTLED-FORMULA-ONE';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
// The judge takes no line that several cells share, with the cell's name left out: every cell promises something else.
const THINGS: Record<string, string> = { A1: 'the lamp', A2: 'the kettle', A3: 'the ladder', A4: 'the bridge', A5: 'the garden', A6: 'the engine', Z1: 'the violin', Z2: 'the harbour', Z3: 'the window' };
const contract = (id: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${(THINGS[id] ?? id)} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${(THINGS[id] ?? id)}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${(THINGS[id] ?? id)}`, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A cell whose scene is still being read does not hold the cells behind it', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'judge-reads-')), text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8');
  const failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const file = 'src/kit/requirement-judge/contract-evidence.ts';

  const judge = (name: string, ids: readonly string[], clock?: { now: () => number; signed: (id: string) => void }) => {
    mkdirSync(join(root, name), { recursive: true });
    const signed: string[] = [], asked: string[] = [], told: string[] = [];
    const landed = ids.map(id => { const n = Number(id.slice(1)) + (id.startsWith('Z') ? 100 : 0); return { id, pr: 201 + n, head: n.toString(16).padStart(40, '0') }; });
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
        ...(clock ? { clockMs: clock.now } : {}),
        sign: (id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); clock?.signed(id); }); },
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

  // First keep each ready cell's readings in a prior round. Slow cells are ordered first.
  const ready = Array.from({ length: 60 }, (_, i) => `Z${i + 10}`);
  const slow = Array.from({ length: 9 }, (_, i) => `A${i + 10}`);
  const earlier = judge('earlier', ready);
  await earlier.round(ready, 0, quick);
  want('all prior readings kept', 60, earlier.signed.length);
  // Advance the simulated signing clock only after the ready line has passed.
  // Real filesystem speed must not consume the simulated signing window.
  let clock = Date.UTC(2026, 11, 27, 9, 0);
  const deadline = clock + 1_500;
  let readySigned = 0, slowStarted = 0;
  let releaseSlow!: () => void;
  const slowGate = new Promise<void>(resolve => { releaseSlow = resolve; });
  const finishWindow = () => { clock = deadline; releaseSlow(); };
  const line = judge('line', [...slow, ...ready], { now: () => clock, signed: id => {
    if (ready.includes(id) && ++readySigned === ready.length) finishWindow();
  } });
  const answers = (name: string) => join(fileMemory(join(root, name, 'state')).root, 'scene-row-reviews');
  cpSync(answers('earlier'), answers('line'), { recursive: true });
  // Release the slow lane after every slow reader has started; waiting for the
  // ready lane to finish here creates a circular wait when a shard is delayed.
  const reader = async (id: string) => {
    if (!slow.includes(id)) return;
    if (++slowStarted === slow.length) releaseSlow();
    await slowGate;
    throw new Error('slow reader arrived after the signing window');
  };
  try {
    await line.round([...slow, ...ready], 10, reader, { signDeadlineMs: deadline });
  } finally { releaseSlow(); }
  want('all 60 ready cells signed despite nine slow readings', ready.slice().sort(), line.signed.slice().sort());
  want('all nine slow readings started', slow.slice().sort(), [...new Set(line.asked)].sort());
  want('no ready cell was read again', [], line.asked.filter(id => ready.includes(id)));
  // A fast answer should sign in this round, while an answer arriving after the
  // deadline is kept for the following round without asking the same question again.
  const timing = judge('timing', ['A10', 'Z10']);
  let release!: () => void;
  const late = new Promise<void>(resolve => { release = resolve; });
  const timed = await timing.round(['A10', 'Z10'], 20, id => id === 'A10' ? late : quick(),
    { signDeadlineMs: Date.now() + 500, signRecovery: { windowMs: 2_000, latestMs: null } });
  want('quick reading signs in the same round', ['Z10'], timing.signed);
  want('late reading is not refused', [], timed.signRefused.map(x => x.cell));
  release();
  await new Promise(resolve => setTimeout(resolve, 100));
  const beforeRetry = timing.asked.filter(id => id === 'A10').length;
  await timing.round(['A10'], 30, quick);
  want('late reading signs in the next round', ['Z10', 'A10'], timing.signed);
  want('late reading is asked only once', beforeRetry, timing.asked.filter(id => id === 'A10').length);
  const failed = judge('failed', ['A10']);
  const broken = await failed.round(['A10'], 40, async () => { throw new Error('reader unavailable'); });
  want('a failed reading does not sign', [], failed.signed);
  want('a failed reading leaves a reason', true, [...broken.notSigned, ...broken.signRefused].some(row => row.cell === 'A10' && !!row.why));
  const failedAsks = failed.asked.length;
  await failed.round(['A10'], 50, quick);
  want('a failed reading is retried next round', true, failed.asked.length > failedAsks);
  want('the retried reading can sign', ['A10'], failed.signed);
  // The actual proof door stores two independent readings; the real body must
  // still respect both a critical gap and an active hold.
  const proofChecks = await withSceneProofs(async ({ green, yellow, rows }) => {
    await green('two-independent-readings', { readers: [rows(), rows()] });
    await yellow('missing-independent-reading', /not read|reading|proved|proof/iu, { readers: [rows()] });
    await yellow('same-conversation', /independent|reading|proof|conversation/iu, { sameConversation: true });
    await yellow('critical-gap', /critical gap/u, { readers: [rows(), rows({ C1: 'critical' })] });
    await yellow('active-hold', /hold|보류|wait/iu, { held: true });
  })(ctx);
  if (!proofChecks.ok) failures.push(`C3: ${proofChecks.diff}`);

  // A receipt can arrive without changing the cell. Exercise the real body,
  // including its refusal cache and its fresh-facts check, over three rounds.
  const id = 'RECEIPT-ARRIVES', pr = 49001, head = 'a'.repeat(40);
  const receiptRoot = join(root, 'receipt');
  let cell: CellIn = { id, title: id, status: 'yellow', evidence: `#${pr} merged`, doneCriterion: 'The focused check passes' };
  let fact: PrFacts = { pr, merged: true, landedHead: head, files: [file], securityFindings: [], receipt: null,
    binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true } as PrFacts;
  const receiptPorts: ButlerPorts = { memory: fileMemory(receiptRoot), merged: new Set([pr]), readCell: () => cell,
    freshFacts: () => new Map([[pr, fact]]), sign: (_id, evidence, _expected, by, commit) => commit(() => { cell = { ...cell, status: 'green', evidence, updatedBy: by.decidedBy }; }),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: q.classification ?? 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'measured' })) }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null, doorHoldMs: 0 };
  const receiptTick = (minute: number) => withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ now: new Date(Date.UTC(2026, 11, 27, 11, minute)), version: '9.9.9', cells: [cell], prFacts: new Map([[pr, fact]]), holds: [], blocks: [], hands: [] }, receiptPorts));
  const noReceipt = await receiptTick(0);
  want('missing receipt prevents signing', 'yellow', cell.status);
  want('missing receipt leaves a reason', true, [...noReceipt.signRefused, ...noReceipt.notSigned].some(row => row.cell === id && !!row.why));
  const stillMissing = await receiptTick(1);
  want('unchanged missing receipt remains unsigned', 'yellow', cell.status);
  // A refusal cached at the previous snapshot must not pin the cell when its
  // named same-head receipt changes. Seed that exact retained decision: the
  // ordinary planning door reports this missing prerequisite without caching it.
  const key = refusalKey({ cell, prs: [pr], facts: new Map([[pr, fact]]), scenes: () => [] });
  want('old missing-receipt refusal is stored', true, appendRefusalCache(receiptPorts.memory.root, { cell: id, ...key,
    why: `missing — #${pr} same-head receipt`, at: '2026-12-27T11:01:00.000Z' }));
  fact = { ...fact, receipt: { head, dir: receiptRoot, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } };
  const arrived = await receiptTick(2);
  want('receipt change invalidates the old refusal', 1, arrived.refusalCache?.changedBy.receipt);
  want('new receipt is judged and signed', [id], arrived.signed);
  ctx.recorder.event('judge-signs-before-reads', { signed: line.signed.length, asked: line.asked.length, receipt: { first: noReceipt.signRefused, second: stillMissing.signRefused, arrived: arrived.signed } });
  return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
} }];
