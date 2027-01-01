// JUDGE-COUNTS-HOW-GREENS-CAME (OP 12-30). From 23 to 30 December the judge signed 1,576 greens; 579 of them (37 %) came three hours
// or more after the cell's last refusal row with no row in between, and nothing recorded whether an input had moved or only the
// three-hour age had made the judge look again. Without that number a longer age for settled refusals cannot be weighed: it saves
// the looks that end in the same refusal and delays every green that only the age brings.
// Real: the judge's round, its refusal rows and its case ledger on disk. Synthetic: the landings, the runs, the reader's words.
//   C1 · cells whose scene run comes back after their refusal are signed as «moved», with the input class that moved and the
//        minutes since the refusal, in the round's sums and in each sign case;
//   E1 · cells whose review turns clear while the round still plans on the kept fact (nothing recorded moves) stay refused while the
//        refusal is carried, and are signed as «aged» once the age has run out · a reader that does not see a claim measured leaves a
//        refusal row that says the judge could not find out, a missing run does not;
//   U1 · cells that are signable at first sight are «first» · a round with no green has all sums at zero.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { readRefusalCache, type GreenCameFrom } from '../../../kit/judge-refusal-cache/index.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'JUDGE-COUNTS-HOW-GREENS-CAME', SCENE = 'SETTLED-FORMULA-ONE', file = 'src/kit/requirement-judge/contract-evidence.ts';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const THINGS: Record<string, string> = { G1: 'the lamp', G2: 'the kettle', G3: 'the ladder' };
const IDS = Object.keys(THINGS);
const AGE_MIN = 180;  // not-policy: the fixture's age of a carried refusal (the scene sets the policy itself)
const SOON_MIN = 20;  // not-policy: a round inside that age
const TEST_LINE = 'bun test src/kit/requirement-judge/contract-review.test.ts'; // the words of a receipt line on the cell, nothing is run
const contract = (id: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${THINGS[id]} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${THINGS[id]}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${THINGS[id]}`, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Every green says whether an input moved, only the age ran out, or the cell was never refused', async run(ctx) {
  const text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8'), failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const start = Math.floor(Date.now() / 60_000) * 60_000; // a signature is stamped with the real time, so the rounds start there
  const at = (minute: number) => new Date(start + minute * 60_000);
  const none = { first: 0, moved: 0, unread: 0, aged: 0, kept: 0 };
  const judge = () => {
    const root = mkdtempSync(join(ctx.universeRoot, 'greens-came-')), home = join(root, 'state'), memory = fileMemory(home), signed: string[] = [], refuse = new Set<string>(), back = new Set<string>();
    const landed = IDS.map((id, i) => ({ id, pr: 401 + i, head: (i + 1).toString(16).repeat(40).slice(0, 40) }));
    const cells = new Map<string, CellIn>(landed.map(({ id, pr }) => [id, { id, title: id, status: 'yellow', contract: contract(id), updatedAt: at(-60).toISOString(),
      evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: ${TEST_LINE} · rc 0` }]));
    /** `review.seen` = what the round was planned on (the kept fact) · `review.now` = what a new read of the pull request says. */
    const review = { seen: true, now: true };
    const factsWith = (reviewCoreClear: boolean) => new Map<number, PrFacts>(landed.map(({ id, pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const facts = factsWith(true);
    const runsOf = ({ pr, head }: { pr: number; head: string }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }));
    const ports = { memory, merged: new Set(facts.keys()), readCell: (id: string) => cells.get(id)!, freshFacts: () => factsWith(review.now),
      sign: (id: string, evidence: string, _expected: unknown, _by: unknown, commit: (go: () => void) => void) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); }); },
      desk: { submit: (kind: string, params: Record<string, string>) => ({ key: `${kind}-${params.cell}`, reused: false, status: 'queued' }), collect: () => [] },
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, simSourceAt: () => text, doorHoldMs: 0,
      simSummaries: () => landed.filter(l => back.has(l.id)).flatMap(runsOf),
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
        const answer = await quotingReader(input);
        return refuse.has(input.cellId) ? { ...answer, requirements: answer.requirements.map(q => ({ ...q, fulfilled: false, reason: 'The scene does not measure this' })) } : answer;
      } } as unknown as ButlerPorts;
    const view = (minute: number): ButlerView => ({ now: at(minute), version: '9.9.9', cells: IDS.map(id => cells.get(id)!), prFacts: factsWith(review.seen), holds: [], blocks: [], hands: [] });
    let last: string[] = [];
    /** The `came` of every sign case in the judge's own case ledger. */
    const cases = (): Record<string, GreenCameFrom | null> => Object.fromEntries(memory.cases(500).filter(c => c.kind === 'sign')
      .map(c => [c.subject, ((c as { extra?: { came?: GreenCameFrom } }).extra?.came) ?? null]));
    return { signed, refuse, back, review, cases, rows: () => readRefusalCache(memory.root),
      said: () => last,
      round: async (minute: number) => { const r = await withPolicies({ refusal_cache_max_age_min: AGE_MIN }, () => runTick(view(minute), ports)); last = [...r.signRefused, ...r.notSigned].map(x => `${x.cell}: ${x.why}`); return r.refusalCache?.greens ?? null; } };
  };

  // C1: no run yet → refused · the runs come back (a recorded input) → signed as «moved»
  const moved = judge();
  want('U1: a round with no green has all sums at zero', [none, []], [await moved.round(0), moved.signed]);
  for (const id of IDS) moved.back.add(id);
  want('C1: the round sums three greens as moved', { ...none, moved: IDS.length }, await moved.round(SOON_MIN));
  want('C1: all three are signed', IDS, [...moved.signed].sort());
  const movedCase = moved.cases().G1;
  want('C1: the sign case says moved, since when, and names the scene runs', ['moved', SOON_MIN, true], [movedCase?.how ?? null, movedCase?.refusedMin ?? null, movedCase?.parts?.includes('scene') ?? false]);

  // E1: the review of the landing turns clear, but the fact the round is planned on is the kept one (nothing recorded moves)
  //     → only the age brings the green
  const aged = judge(); aged.review.seen = false; aged.review.now = false;
  for (const id of IDS) aged.back.add(id);
  want('E1: no clear review, nothing signed', [none, []], [await aged.round(0), aged.signed]);
  aged.review.now = true;
  want('E1: inside the age the refusal is carried and nothing is signed', [none, []], [await aged.round(SOON_MIN), aged.signed]);
  want('E1: past the age the round sums three greens as aged', { ...none, aged: IDS.length }, await aged.round(AGE_MIN + 1));
  want('E1: the sign case says aged, since when and what it waited for', { how: 'aged', refusedMin: AGE_MIN + 1, wait: 'review' }, aged.cases().G1 ?? aged.said());

  // E1: a reader that does not see the claim measured → the refusal row says that the judge could not find out · a missing run does not
  const blind = judge();
  for (const id of IDS) { blind.back.add(id); blind.refuse.add(id); }
  want('E1: a reader that does not see it measured signs nothing', [none, []], [await blind.round(0), blind.signed]);
  want('E1: its refusal row is marked unsure', IDS.map(() => true), IDS.map(id => blind.rows().get(id)?.unsure ?? false));
  const plain = judge(); await plain.round(0);
  want('E1: the row of a missing run is there and is not', IDS.map(() => 'sure'), IDS.map(id => { const row = plain.rows().get(id); return !row ? 'no row' : row.unsure ? 'unsure' : 'sure'; }));

  // U1: signable at first sight
  const first = judge();
  for (const id of IDS) first.back.add(id);
  want('U1: the round sums three greens as first', { ...none, first: IDS.length }, await first.round(0));
  want('U1: the sign case says first and nothing else', { how: 'first' }, first.cases().G1 ?? null);

  ctx.recorder.event('judge.greens-came', { moved: movedCase ?? null, aged: aged.cases().G1 ?? null, first: first.cases().G1 ?? null });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
