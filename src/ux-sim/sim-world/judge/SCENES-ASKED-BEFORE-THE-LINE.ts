// 12-28: no cell turned green for 88 minutes. The judge asked for a scene run only at a cell's turn in the sign line; the line ended first, 304 cells
// told «request limit, next round» were never asked for again, so no scene came back. Real: the judge's round and its memory on disk.
// Synthetic: the landings, the desk, the slow reads, the sign deadline.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'SCENES-ASKED-BEFORE-THE-LINE', SCENE = 'SETTLED-FORMULA-ONE';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const THINGS: Record<string, string> = { A1: 'the lamp', A2: 'the kettle', A3: 'the ladder', A4: 'the bridge', A5: 'the garden', A6: 'the engine' };
const IDS = Object.keys(THINGS);
const contract = (id: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${THINGS[id]} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${THINGS[id]}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${THINGS[id]}`, proof }] });
const file = 'src/kit/requirement-judge/contract-evidence.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Missing scene runs are asked for before the sign line, and a cell over the limit comes first in the next round', async run(ctx) {
  const text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8'), failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };

  const start = Math.floor(Date.now() / 60_000) * 60_000; // a signature is stamped with the real time, so the rounds start there
  const judge = () => {
    const root = mkdtempSync(join(ctx.universeRoot, 'judge-asks-')), asks: string[] = [], signed: string[] = [], cards: string[] = [], back = new Set<string>(), refuse = new Set<string>();
    const landed = IDS.map((id, i) => ({ id, pr: 301 + i, head: (i + 1).toString(16).repeat(40).slice(0, 40) }));
    const cells = new Map<string, CellIn>(landed.map(({ id, pr }) => [id, { id, title: id, status: 'yellow', contract: contract(id),
      evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }]));
    const facts = new Map<number, PrFacts>(landed.map(({ id, pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const summaries = () => landed.filter(l => back.has(l.id)).flatMap(({ pr, head }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`,
      summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }))) as unknown as ReturnType<NonNullable<ButlerPorts['simSummaries']>>;
    /** One round; `readMs` = how long one fresh read of a cell's landings takes. */
    const round = (minute: number, readMs = 0, view: Partial<ButlerView> = {}) => {
      const ports = { memory: fileMemory(join(root, 'state')), merged: new Set(facts.keys()), readCell: (id: string) => cells.get(id)!,
        freshFacts: () => { if (readMs) Bun.sleepSync(readMs); return facts; }, // the wait: a git read on a loaded machine
        sign: (id: string, evidence: string, _expected: unknown, _by: unknown, commit: (write: () => void) => void) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); }); },
        desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'sim-scene') asks.push(params.cell!); return { key: `${kind}-${params.cell}`, reused: false, status: 'queued' }; }, collect: () => [] },
        expireHolds: () => [], post: (_key: string, _to: string, body: string) => { cards.push(body); return cards.length; }, answerHand: () => null, escalateHand: () => null, simSourceAt: () => text, simSummaries: summaries, doorHoldMs: 0,
        judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
          const answer = await quotingReader(input);
          return refuse.has(input.cellId) ? { ...answer, requirements: answer.requirements.map(q => ({ ...q, fulfilled: false, reason: 'The scene does not measure this' })) } : answer;
        } } as unknown as ButlerPorts;
      return runTick({ now: new Date(start + minute * 60_000), version: '9.9.9', cells: IDS.map(id => cells.get(id)!), prFacts: facts, holds: [], blocks: [], hands: [], ...view }, ports);
    };
    /** The round before was cut: these cells are its left-overs. */
    const leaveOver = (ids: string[]) => { const memory = fileMemory(join(root, 'state')); memory.writeState({ ...memory.readState(), signCarry: ids }); };
    return { round, asks, signed, cards, back, refuse, leaveOver, cell: (id: string) => cells.get(id)! };
  };

  // Every cell lacks its scene run and one read takes most of a second: the sign time is over after a few cells. All six runs are asked for all the same.
  const slow = judge();
  const cut = await slow.round(0, 600, { signDeadlineMs: Date.now() + 3_000 });
  want('all missing runs are asked for in a round whose sign time is short', IDS, [...new Set(slow.asks)].sort());
  want('a cell just asked for is not refused', [], cut.signRefused.map(x => x.cell));

  // At most two requests a round: the cells left out come first in the next round, and none is asked for twice.
  const few = judge(), perRound: number[] = [];
  let last: unknown;
  for (const minute of [0, 10, 20]) { const n = few.asks.length; last = await withPolicies({ desk_submit_per_tick: 2 }, () => few.round(minute)); perRound.push(few.asks.length - n); }
  want('the limit holds, and the rest follows round by round', [[2, 2, 2], IDS], [perRound, [...few.asks].sort()]);
  want('the round tells what it asked for and what is still owed', { asked: 2, owed: 0 }, (last as { sceneAsks?: unknown }).sceneAsks);

  // The run came back green: the next round signs that cell, by the same judgment as before.
  few.back.add('A1');
  await few.round(30);
  want('the cell whose scene run is back is signed, the others are not', ['A1'], few.signed);

  // Half an hour without a green: one card with the counts of the last round, and none again in the same hour.
  const quiet = judge(), alarm = () => quiet.cards.filter(c => c.includes('no cell turned green'));
  quiet.back.add('A1');
  await withPolicies({ green_silence_alarm_min: 30 }, async () => { for (const minute of [0, 20]) await quiet.round(minute); });
  want('twenty minutes are no alarm', [['A1'], 0], [quiet.signed, alarm().length]);
  await withPolicies({ green_silence_alarm_min: 30 }, async () => { for (const minute of [45, 50]) await quiet.round(minute); });
  want('one card after half an hour, with the counts', [1, true], [alarm().length, /Last round \d\d:\d\dZ: \d+ to sign, 0 signed/.test(alarm()[0] ?? '')]);

  // A left-over cell with an unchanged refusal stands behind a new cell, and in front again when it has waited too long.
  const places = async (minute: number) => {
    const order = judge(), turns: string[] = [];
    for (const id of ['A1', 'A2']) { order.back.add(id); order.refuse.add(id); }
    const at = (m: number, ids: string[]) => withPolicies({ refusal_cache_max_age_min: 20 }, () => order.round(m, 0, { cells: ids.map(order.cell) }));
    await at(0, ['A2']);
    order.leaveOver(['A2']);
    for (const x of (await at(minute, ['A1', 'A2'])).signRefused) if (!turns.includes(x.cell)) turns.push(x.cell);
    return turns;
  };
  want('the new cell has its turn before the unchanged refusal', ['A1', 'A2'], await places(25));
  want('a refusal that waited twice its age is in front again', ['A2', 'A1'], await places(45));

  ctx.recorder.event('judge-asks-first', { slow: slow.asks.length, perRound, signed: few.signed });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
