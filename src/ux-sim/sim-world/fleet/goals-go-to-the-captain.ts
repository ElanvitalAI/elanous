// GOALS-GO-TO-THE-CAPTAIN — ordinary goals of the fleet get a captain in the lane beside the measuring of cells. Real code: lendLoop, laneWidth, pieceOf,
// nextGoal, the ledger with its turns, the carry round and nodeRefill for the ordinary bodies. Servers and captains are those of CONDUCTOR-LENDS-A-CHUNK.
import assert from 'node:assert/strict';
import { readLedger, saveLedger, takeShipTicketsFromLedger, writeShipResultToLedger, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { laneWidth, nextGoal, pieceOf } from '../../../kit/fleet-conductor/lend-goals.js';
import { chunkRows, type ChunkRow, type GoalLanePolicy } from '../../../kit/fleet-conductor/lend-policy.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { readCheckpointState } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world } from './CONDUCTOR-LENDS-A-CHUNK.js';
import { goal } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN, NOW = Date.parse('2026-12-24T01:00:00Z'), HEAD = 'a'.repeat(40), WHOLE = 'b'.repeat(40);
const contract = (claim: string, security4 = 'none') => ({ contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4, proof: { kind: 'sim', ref: 'fleet/NEW-SCENE', status: 'new' } }], edges: [{ id: 'E1', case: 'the list is empty', expect: 'fixed', proof: { kind: 'test', ref: 'src/list.test.ts', status: 'new' } }] });
const order = (id: string, more: Partial<GoalRow> = {}): GoalRow => ({ ...goal(id, 'verified'), kind: 'implement', route: 'goal', world: 'ops', priority: 'P1', title: `Name the reason in ${id}`, done: 'The list names the reason', attempts: 0, at: '2026-12-24T00:00:00Z', files: [],
  goal: `${id} — name the reason\n\nTask: the list names the reason of each row.\nFiles: src/list.ts\n\n1. \`git fetch origin main && git checkout -B fleet/x origin/main\`.\n2. \`git push\` and \`gh pr create\`.`, contract: contract('The list names the reason') as never, ...more }) as GoalRow;
type World = ReturnType<typeof world>;
/** The lane in a world whose measuring lane has no plan. The captain settles its one piece as `says` tells. */
function lane(root: string, name: string, says: Parameters<typeof world>[2], goals: readonly GoalRow[], values: Partial<GoalLanePolicy> = {}): World & { asked: string[] } {
  const a = world(root, name, says, { pieces: 1 }), asked: string[] = [], p: GoalLanePolicy = { ...a.d().policy.grid.lend.goals!, ...values };
  a.w.lend = { ...a.w.lend, goals: p }; const l = readLedger(a.d()); l.goals = Object.fromEntries(goals.map(g => [g.id, g])); saveLedger(a.d(), l);
  Object.assign(a.p, { plan: () => 'no plan of the green command', goals: async (taken: ReadonlySet<string>, o: { batch: string; captain: string }) => {
    const next = nextGoal(readLedger(a.d()), a.w.lend.goals!, taken); if (typeof next === 'string') return next; asked.push(next.goal);
    return { chunk: { batch: o.batch, captain: o.captain, base: '1'.repeat(40), places: 1, tries: 2, want: 0, envelopes: [next.piece] }, goals: { [envelopeId(next.piece)]: [next.goal] } };
  } });
  const carry = a.p.carry; Object.assign(a.p, { carry: async (...x: Parameters<typeof carry>) => { const book = await carry(...x); if (book.kept && Object.keys(book.kept).length) book.gathered = { branch: `grid/${book.batch}`, head: WHOLE }; return book; } });
  return Object.assign(a, { asked });
}
const windows = async (a: World, enough: () => boolean) => { for (let n = 0; n < 40 && !enough(); n++) { await a.loop(); a.w.now += MIN; } assert.ok(enough(), `the lane does not come to an end: ${JSON.stringify(a.events('chunk-goals').slice(-2))} ${JSON.stringify(a.events('chunk-stop').slice(-2))}`); };
const ended = (a: World, n = 1) => () => a.rows().filter(r => r.end).length >= n, row = (a: World, id: string) => readLedger(a.d()).goals[id]!;

function whichGoals(p: GoalLanePolicy): void {
  const e = pieceOf(order('GOOD'), p); assert.ok(typeof e === 'object', String(e));
  assert.deepEqual([e.write, e.done.map(d => [d.id, d.show]), /git push|pr create/u.test(e.do), e.never.length > 0], [['src/list.ts'], [['C1', ['fleet/NEW-SCENE']], ['E1', ['src/list.test.ts']]], false, true]);
  const no = (more: Partial<GoalRow>, what: RegExp) => assert.match(String(pieceOf(order('NO', more), p)), what);
  no({ contract: contract('The list names the reason', 'secret') as never }, /secrets, rights or deletion/u); no({ title: 'Show the price and the budget' }, /«budget»/u); no({ title: 'The relay counts again' }, /«relay»/u);
  no({ files: ['src/auth/session.ts'] }, /«auth/u); no({ files: ['src/billing/plan.ts'] }, /«billing»/u); no({ goal: 'List the rows\n\nTask: the list shows the vault.\nFiles: src/list.ts' }, /«vault»/u); no({ goal: 'List the rows\n\nTask: names.\nFiles: src/list.ts, src/customer/list.ts' }, /«customer»/u);
  no({ done: 'A customer sees it' }, /«customer»/u); no({ kind: 'main-red' }, /no waiting goal of the product/u); no({ world: 'desktop' }, /its world is desktop/u); no({ attempts: 1 }, /history/u);
  no({ wait: { code: 'goal-hold', since: '2026-12-24T00:00:00Z' } as never }, /it waits: goal-hold/u); no({ contract: undefined }, /no contract/u); no({ terms: { commitOnly: true } as never }, /terms of its own/u);
}

function howWide(p: GoalLanePolicy): void {
  const usual = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`U${i}`, order(`U${i}`, { status: i < 8 ? 'done' : 'failed', progressAt: '2026-12-24T00:30:00Z' })]));
  const rows = (good: readonly boolean[], at = NOW - HOUR): Record<string, ChunkRow> => Object.fromEntries(good.map((ok, i) => [`c${i}`, { batch: `c${i}`, captain: 'x', lane: 'goals' as const, at: new Date(at).toISOString(), until: at, goals: { [`G${i}`]: 'e' }, end: { at: new Date(at + i).toISOString(), why: '', pieces: 1, results: 1, green: 0, read: ok ? 1 : 0, awayMin: 0, captains: 1 } }]));
  const width = (good: readonly boolean[], more: { at?: number } = {}) => laneWidth({ goals: usual, chunks: rows(good, more.at) }, p, NOW).width, yes = (n: number) => Array<boolean>(n).fill(true), few = [...yes(5), ...Array<boolean>(5).fill(false)];
  assert.deepEqual([width([]), width(yes(9)), width(yes(10)), width(yes(20)), width(yes(30))], [2, 2, 4, 8, 8], 'two, then four, then eight');
  assert.deepEqual([width([...yes(7), false, false, false]), width(few), width([...yes(10), ...few])], [4, 0, 0], 'one goal less is no difference; a worse sample closes the lane for new goals');
  assert.equal(width(few, { at: NOW - 25 * HOUR }), 2, 'a day later it begins again'); assert.equal(laneWidth({ goals: usual, chunks: {} }, { ...p, atOnce: 0 }, NOW).width, 0);
}

async function aGoalComesToAPullRequest(root: string): Promise<void> {
  const a = lane(root, 'whole', () => ({ settled: 'agreed', head: HEAD }), [order('ONE'), order('RELAY', { title: 'The relay counts again' })]); let turn = 0;
  // While the captain works, the ordinary placement comes by: the goal has no second body, the other one gets its own.
  a.w.onRound = async () => { if (!turn++) await a.fill(); }; a.w.nth = 0;
  await windows(a, ended(a)); const g = row(a, 'ONE'), end = a.rows()[0]!;
  assert.deepEqual([end.lane, end.end!.read, g.status, g.ship?.expectedHead, g.ship?.branch, a.w.ordinary, a.asked], ['goals', 1, 'ship', WHOLE, `grid/${end.batch}`, ['RELAY'], ['ONE']]);
  // The same goal comes a second time: no second captain and no ordinary body.
  await a.loop(); await a.fill(); assert.deepEqual([a.rows().length, a.asked.length, a.w.ordinary], [1, 1, ['RELAY']]);
  // HQ cannot ship it: after its tries an ordinary body goes on from the commit. Nothing is a card, nothing begins again from main.
  const d = a.d('ship'), l = readLedger(d);
  for (let i = 0; i < d.policy.ship.retryMax; i++) { a.w.now += HOUR; const [job] = takeShipTicketsFromLedger(a.d('ship'), l); assert.ok(job, `no try ${i}`); writeShipResultToLedger(a.d('ship'), l, job, { ok: false, detail: 'fetch: the server is gone', unreached: true }, []); }
  assert.deepEqual([l.goals.ONE!.status, l.goals.ONE!.goesOn, l.goals.ONE!.ship, readCheckpointState(d).goals.ONE?.head], ['verified', true, undefined, HEAD]);
}

async function whatACaptainCannotFinish(root: string): Promise<void> {
  // The reader says no: the goal goes to an ordinary body, which goes on from the commit, and no other captain gets it.
  const no = lane(root, 'objected', () => ({ settled: 'objected', head: HEAD }), [order('NO')]); await windows(no, ended(no));
  assert.deepEqual([row(no, 'NO').status, row(no, 'NO').goesOn], ['verified', true]); await no.fill(); assert.deepEqual([no.w.ordinary, no.w.seeded], [['NO'], [`NO ${HEAD}`]]);
  // Its server is taken back in the middle: another captain goes on under the same row.
  const cut = lane(root, 'cut', () => ({ settled: 'agreed', head: HEAD }), [order('CUT')]); cut.w.onRound = n => { if (n === 1) cut.w.gone.add(cut.w.begun[0]!.at); }; await windows(cut, ended(cut));
  assert.deepEqual([cut.rows().length, new Set(cut.w.begun.map(b => b.at)).size >= 1, row(cut, 'CUT').status], [1, true, 'ship']);
  // No server has a place: the goal is free again for the ordinary road, and it counts for nothing.
  const full = lane(root, 'full', () => null, [order('FULL')]), hosts = full.w.hosts; full.w.hosts = []; await windows(full, ended(full)); assert.ok(full.rows()[0]!.end!.noPlace); full.w.hosts = hosts;
  await full.fill(); assert.deepEqual([full.w.ordinary, laneWidth(readLedger(full.d()), full.w.lend.goals!, full.w.now).width], [['FULL'], 2]);
}

async function twoAtOnceAndOff(root: string): Promise<void> {
  const a = lane(root, 'two', () => null, ['A', 'B', 'C'].map(id => order(id))); await a.loop(); assert.deepEqual([a.rows().filter(r => !r.end).length, new Set(a.rows().flatMap(r => Object.keys(r.goals))).size], [2, 2], 'two goals have a captain, each its own');
  const off = lane(root, 'off', () => null, [order('A')], { atOnce: 0 }); await off.loop(); assert.deepEqual([off.rows().length, off.events('chunk-goals').length], [0, 1]); await off.loop(); assert.equal(off.events('chunk-goals').length, 1, 'it is said once');
  await off.fill(); assert.deepEqual(off.w.ordinary, ['A']); assert.equal(chunkRows(readLedger(off.d())).length, 0);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOALS-GO-TO-THE-CAPTAIN', title: 'Ordinary goals of the fleet get a captain: one lease, no second body, a worse road closes by itself, and what is not finished goes on in an ordinary body', async run(ctx) {
  try {
    const p = world(ctx.universeRoot, 'values', () => null).d().policy.grid.lend.goals!; whichGoals(p); howWide(p);
    for (const part of [aGoalComesToAPullRequest, whatACaptainCannotFinish, twoAtOnceAndOff]) { await part(ctx.universeRoot); ctx.recorder.event('row', { part: part.name, result: 'ok' }); }
    return { ok: true as const };
  } catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a goal of the fleet is not carried by a captain as it should be'); }
} }];
