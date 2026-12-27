// FLEET-PLACES-BY-THE-DSP-LINE — the edges between DSP's line and the fleet's placing (내부 문서 `DISPATCH-LINE` §8).
// Real: the DSP tick (tickAgent over the hand-steward body, which writes the line), the conductor's nodePlace, the ledger, the line and answer files,
// the failure inbox. Synthetic: the servers (how many seats they have) and the launch door. No scene writes an answer for the code it checks.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { ANSWER_FILE, LINE_FILE, LINE_STATE_FILE, loadFleetLinePolicy, writeDspFleetLine, type FleetAnswer, type FleetLine } from '../../../kit/dispatch/fleet-line.js';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { createBody, liveDeps, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-26T09:00:00.000Z');
export const at = (min: number): Date => new Date(T0 + min * 60_000);   // not-policy: minutes to milliseconds
const BOARD = '0.4.29';

export function world(root: string, sub: string) {
  const state = join(root, sub), dir = agentHome(state, 'fleet-conductor'), dsp = agentHome(state, 'dsp');
  mkdirSync(dir, { recursive: true });
  const p = loadFleetConductorPolicy();
  const policy = { ...p, yield: { ...p.yield, explorationShare: 0, forcedCapsule: false } };
  const row = (id: string, kind: string, waitedMin: number, more: Partial<GoalRow> = {}): GoalRow => ({ id, title: id, done: '', version: BOARD, kind, world: 'fleet', priority: 'P0', route: 'goal', why: '',
    status: 'verified', at: at(-waitedMin).toISOString(), attempts: 0, triedHosts: [], goal: `Do ${id}.`, ...more } as GoalRow);
  const save = (l: unknown) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
  const ledger = () => readLedger({ dir });
  const add = (...rows: GoalRow[]) => { const l = existsSync(join(dir, 'ledger.json')) ? ledger() : { goals: {}, batches: {}, pregates: {} } as unknown as ReturnType<typeof ledger>; for (const g of rows) l.goals[g.id] = g; save(l); };
  const board = (on = true) => on ? writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ boards: [BOARD, '0.4.30'] })) : writeFileSync(join(dir, 'candidates.json'), '{}');
  board();
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
  const w = { seats: 1, launched: [] as string[], asks: [] as Array<{ extra: number; why: string }>, drain: null as string | null };
  const ports = { hosts: () => ['host-1'], resourceRoom: () => ({ cap: 64, left: w.seats, slots: w.seats }), accountPin: () => ({ account: null, why: 'sim' }), mail: () => true,
    launch: (_host: string, _batch: string, goals: readonly { id: string }[]) => { w.launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'started' }; },
    resolveAskedBase: (base: string) => base === 'a'.repeat(40) ? { ok: true, commit: 'a'.repeat(40) } : { ok: false, detail: 'unknown synthetic base' },
    seedRepair: (_host: string, target: { head: string }) => ({ ok: true, base: target.head }),
    capacityAskRead: () => null, capacityAskWrite: (ask: { extra: number; why: string }) => { w.asks.push(ask); return true; } } as unknown as ConductorPorts;
  /** One placing round of the real conductor. Returns the goals it started, in order. */
  const round = (min: number, seats = 1): string[] => { w.seats = seats; const before = w.launched.length; nodePlace({ dir, runId: `round-${min}-${before}`, now: at(min), policy, ports }); return w.launched.slice(before); };
  const card = loadCard('dsp'), memory = fileAgentMemory(state, card.id, card.supervisor), live = liveDeps(state, card);
  const deps = { readHands: () => [], readCells: () => ({ version: BOARD, cells: [] }), readHints: () => ({}), post: () => null,
    lookAtSeats: live.lookAtSeats, writeSeats: live.writeSeats, stepForSeats: live.stepForSeats, writeFleetLine: live.writeFleetLine } as unknown as DspDeps;
  /** One real DSP tick: it renews the line. */
  const tick = async (min: number) => { const r = await tickAgent(card, createBody({ card, stateRoot: state }, deps), { memory, post: () => null, beat() {}, speak() {}, llm: null }, at(min)); assert.equal(r.error, undefined); };
  /** DSP names goals for the front, through the function its own actions use. */
  const name = (min: number, ...ids: string[]) => writeDspFleetLine(state, at(min), ids.map(id => ({ id, rule: 'longest-wait', why: 'sim' })));
  const line = (): FleetLine => JSON.parse(readFileSync(join(dsp, LINE_FILE), 'utf8')) as FleetLine;
  const answer = (): FleetAnswer => JSON.parse(readFileSync(join(dir, ANSWER_FILE), 'utf8')) as FleetAnswer;
  const events = (kind: string): Array<Record<string, unknown>> => existsSync(join(dir, 'events.jsonl'))
    ? readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e.kind === kind) : [];
  const end = (...ids: string[]) => { const l = ledger(); for (const id of ids) { const g = l.goals[id]!; g.status = 'done'; const b = l.batches[g.batch!]; if (b) { b.state = 'harvested'; b.finishedAt = at(0).toISOString(); } } save(l); };
  const batchesOf = (id: string): number => Object.values(ledger().batches).filter(b => b.goals.includes(id)).length;
  return { state, dir, dsp, w, row, add, save, ledger, board, round, tick, name, line, answer, events, end, batchesOf, policy, ports };
}
export const scene = (id: string, title: string, run: (w: ReturnType<typeof world>, root: string) => Promise<Record<string, unknown> | void>): SimWorldScenario => ({
  id, title,
  async run(ctx) {
    try { const said = await run(world(ctx.universeRoot, 'w'), ctx.universeRoot); ctx.recorder.event('dsp-line', { id, ...(said ?? {}) }); return { ok: true }; }
    catch (e) { return { ok: false, reason: title, diff: String((e as Error)?.stack ?? e).replace(/\s+/g, ' ').slice(0, 1500) }; }
  },
});
export const many = (w: ReturnType<typeof world>, prefix: string, kind: string, n: number, waited: number, more: Partial<GoalRow> = {}) => Array.from({ length: n }, (_, i) => w.row(`${prefix}-${i}`, kind, waited - i, more));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('DSP-LINE-STALE-FRONT-EXPIRES', 'An expired named place ends even when DSP has stopped renewing the line', async (base) => {
    const w = { ...base, answer: () => {
      const answer = base.answer();
      if (!answer.dropped) throw new Error('Expected dropped places in the fleet answer');
      return { ...answer, dropped: answer.dropped };
    } };
    // Ordinary order favors OLD; a second named goal must take the only seat instead.
    w.add(w.row('OLD', 'feature', 100, { priority: 'P1' }), w.row('NEXT', 'feature', 50, { priority: 'P1' }));
    w.name(0, 'OLD', 'NEXT');
    const line = w.line();
    writeFileSync(join(w.dsp, LINE_FILE), JSON.stringify({ ...line, until: at(1).toISOString(), front: line.front.map(f => ({ ...f, until: at(f.id === 'OLD' ? 2 : 10).toISOString() })) }));
    assert.deepEqual(w.round(2), ['NEXT']);
    assert.equal(w.answer().line_state, 'stale');
    assert.deepEqual(w.answer().dropped.find(x => x.id === 'OLD'), { id: 'OLD', why: 'its front place ended' });
  }),
  scene('DSP-LINE-SKIPS-THE-UNCURABLE', 'A refused repair yields its rule place, retries after the window, and named goals are still answered', async (w) => {
    const p = loadFleetLinePolicy(join(import.meta.dir, '../../../..'), w.state);
    const bad = 'LAND-REPAIR-501', good = 'REPAIR-GOOD';
    w.add(w.row(bad, 'land-repair', 100));
    await w.tick(0);
    // Limit the rule to one place of this kind, without changing the operator policy.
    const line = w.line();
    writeFileSync(join(w.dsp, LINE_FILE), JSON.stringify({ ...line, rules: line.rules.map(r => ({ ...r, perKind: { ...r.perKind, 'land-repair': 1 } })) }));
    w.round(1);
    assert.equal(w.answer().refused.find(x => x.id === bad)?.code, 'repair-refused');
    w.add(w.row(good, 'land-repair', 50));
    assert.deepEqual(w.round(2), [good]);
    assert.deepEqual(w.answer().skipped, [{ id: bad, code: 'repair-refused', until: at(1 + p.noFrontMin).toISOString() }]);
    w.end(good);
    w.round(1 + p.noFrontMin);
    assert.equal(w.answer().refused.find(x => x.id === bad)?.code, 'repair-refused');
    w.name(2 + p.noFrontMin, bad);
    for (const t of [3 + p.noFrontMin, 4 + p.noFrontMin]) {
      w.round(t);
      const r = w.answer().refused.find(x => x.id === bad);
      assert.equal(r?.code, 'repair-refused'); assert.ok(r?.why); assert.ok(r?.owner);
      assert.ok(!w.answer().skipped?.some(x => x.id === bad));
    }
    // Missing and malformed memory both start with no exclusions.
    for (const [sub, broken] of [['missing', false], ['broken', true]] as const) {
      const x = world(w.state, sub); x.add(x.row(bad, 'land-repair', 100)); await x.tick(0);
      if (broken) writeFileSync(join(x.dir, LINE_STATE_FILE), '{broken');
      x.round(1); assert.equal(x.answer().refused.find(r => r.id === bad)?.code, 'repair-refused');
    }
  }),
  scene('DSP-LINE-ORDINARY', 'Cells of the board, DSP writes the line, the fleet places in that order, and the answer changes the next line', async (w) => {
    // The board's cells as the conductor holds them: old new work, a hand-sent ask, and two P0 goals nobody marked that unblock green proofs.
    w.add(w.row('IMPL-OLD', 'implement', 300), w.row('IMPL-P1', 'implement', 400, { priority: 'P1' }), w.row('ASK', 'implement', 50, { askRunId: 'run-ask', version: 'ask' }),
      w.row('SIM-SCENE-A', 'sim-scene', 20), w.row('JUDGE-EVIDENCE-B', 'judge-evidence', 10), w.row('IMPL-NEW', 'implement', 5));
    await w.tick(0);
    assert.equal(w.line().by, 'DSP');
    // C1 the unmarked P0 goals that unblock take the next free seats, before the ask and before older work
    const first = [...w.round(1), ...w.round(1)];
    assert.deepEqual(first, ['SIM-SCENE-A', 'JUDGE-EVIDENCE-B']);
    // C2 DSP names a goal: it takes the very next seat, and the answer says where
    w.name(2, 'IMPL-NEW');
    assert.deepEqual(w.round(3), ['IMPL-NEW']);
    const a = w.answer();
    assert.deepEqual([a.contract, a.line_state, a.placed.map(x => `${x.id}@${x.host}`)], ['fleet-answer@1', 'fresh', ['IMPL-NEW@host-1']]);
    // C3 the answer comes back: DSP's next tick no longer names the goal that got its seat
    assert.deepEqual(w.line().front.map(f => f.id), ['IMPL-NEW']);
    await w.tick(4);
    assert.deepEqual(w.line().front, []);
    // nobody starves: the ask and the P1 goal are placed in the following rounds
    const rest: string[] = []; for (let i = 0; i < 6; i++) rest.push(...w.round(5 + i));
    assert.deepEqual([...rest].sort(), ['ASK', 'IMPL-OLD', 'IMPL-P1']);
    return { first, rest };
  }),
  scene('DSP-LINE-LATE-OR-GONE', 'DSP stops, BRD stops, the line file is missing, broken, half written or past its time: the fleet goes on and says so once', async (w) => {
    const ttl = (await import('../../../kit/dispatch/fleet-line.js')).loadFleetLinePolicy(join(import.meta.dir, '../../../..'), w.state).ttlMin, t1 = 1 + ttl + 5, t2 = t1 + 4 + ttl + 5;   // t1, t2: the line written at 1 and at t1+4 is late
    w.add(...many(w, 'IMPL', 'implement', 12, 100, { priority: 'P1' }), w.row('NAMED', 'implement', 1, { priority: 'P1' }));
    // E1 no line file at all: today's order, an answer that says «absent», no alarm
    assert.deepEqual(w.round(0), ['IMPL-0']);
    assert.deepEqual([w.answer().line_state, w.events('dsp-line-stale').length], ['absent', 0]);
    // DSP writes once and names a goal, then stops ticking
    w.name(1, 'NAMED');
    assert.equal(w.round(2, 0).length, 0);   // no seat this round
    // E2 past its time (fleet_line.ttl_min): the last line still gives the order, the fleet places, one event and one record for DSP
    assert.deepEqual(w.round(t1), ['NAMED']);
    assert.equal(w.answer().line_state, 'stale');
    assert.deepEqual(w.round(t1 + 1), ['IMPL-1']); assert.deepEqual(w.round(t1 + 2), ['IMPL-2']);
    assert.equal(w.events('dsp-line-stale').length, 1);
    assert.deepEqual(failures(w.state).filter(f => f.ref === 'dsp-fleet-line').map(f => [f.by, f.count]), [['DSP', 1]]);
    // E3 the file is broken, then cut off in the middle of a write: the last good line, and placing goes on
    writeFileSync(join(w.dsp, LINE_FILE), '{"contract":"fleet-line@1","at":"2026-12-2');
    assert.deepEqual(w.round(t1 + 3), ['IMPL-3']);
    assert.equal(w.answer().line_state, 'stale');
    // E4 a writer's unfinished temporary file beside a good line is never read
    w.name(t1 + 4); writeFileSync(join(w.dsp, `${LINE_FILE}.999.abc.tmp`), '{"contract":"fleet-li');
    assert.deepEqual(w.round(t1 + 5), ['IMPL-4']);
    assert.deepEqual([w.answer().line_state, w.events('dsp-line-read').length], ['fresh', 1]);
    // E5 late again: said again, once
    assert.deepEqual(w.round(t2), ['IMPL-5']); assert.deepEqual(w.round(t2 + 1), ['IMPL-6']);
    assert.equal(w.events('dsp-line-stale').length, 2);
    // E6 BRD stops: the board is not read any more. What waits is still placed, and a named goal still goes first.
    w.board(false); await w.tick(t2 + 2); w.add(w.row('LATE-NAMED', 'implement', 0, { priority: 'P1' })); w.name(t2 + 2, 'LATE-NAMED');
    assert.deepEqual([...w.round(t2 + 3), ...w.round(t2 + 4)], ['LATE-NAMED', 'IMPL-7']);
    return { stale: w.events('dsp-line-stale').length };
  }),
  scene('DSP-LINE-NAMES-CHECKED', 'A goal named twice, a cell that landed, a goal that runs already and a name that does not exist take no seat', async (w) => {
    w.add(...many(w, 'IMPL', 'implement', 4, 100, { priority: 'P1' }), w.row('TWICE', 'implement', 1, { priority: 'P1' }), w.row('LANDED', 'implement', 1, { priority: 'P1', status: 'done' }), w.row('RUNS', 'implement', 1, { priority: 'P1' }));
    w.name(0, 'RUNS'); assert.deepEqual(w.round(1), ['RUNS']);
    // a line as a writer with a fault could leave it: the reader has to stand it
    const good = w.line(), until = at(90).toISOString();
    writeFileSync(join(w.dsp, LINE_FILE), JSON.stringify({ ...good, at: at(2).toISOString(), until, front: ['TWICE', 'TWICE', 'LANDED', 'RUNS', 'NO-SUCH-GOAL'].map(id => ({ id, rule: 'longest-wait', until })).concat([{ id: 'IMPL-3', rule: 'made-up-rule', until }]) }));
    assert.deepEqual(w.round(3), ['TWICE']);
    const dropped = Object.fromEntries((w.answer().dropped ?? []).map(x => [x.id, x.why]));
    assert.deepEqual(Object.keys(dropped).sort(), ['IMPL-3', 'LANDED', 'NO-SUCH-GOAL', 'RUNS']);
    assert.deepEqual(w.round(4), ['IMPL-0']);   // the line still names it: it runs, so it takes no second seat
    assert.deepEqual([w.batchesOf('TWICE'), w.batchesOf('RUNS'), w.batchesOf('LANDED'), w.ledger().goals['LANDED']!.status], [1, 1, 0, 'done']);
    assert.match(dropped['LANDED']!, /done/); assert.match(dropped['RUNS']!, /runs already/); assert.match(dropped['NO-SUCH-GOAL']!, /no such goal/); assert.match(dropped['IMPL-3']!, /not in the policy/);
    return { dropped };
  }),
  scene('DSP-LINE-TWO-TICKS', 'Two DSP ticks at once leave one whole line, and no goal is placed twice', async (w) => {
    w.add(...many(w, 'IMPL', 'implement', 6, 100, { priority: 'P1' }), w.row('NAMED', 'implement', 1, { priority: 'P1' }));
    w.name(0, 'NAMED');
    await Promise.all([w.tick(1), w.tick(1), Promise.resolve().then(() => w.name(1, 'NAMED')), Promise.resolve().then(() => w.name(1, 'IMPL-5'))]);
    const l = w.line();
    assert.equal(l.contract, 'fleet-line@1');
    assert.equal(new Set(l.front.map(f => f.id)).size, l.front.length);
    assert.ok(l.front.some(f => f.id === 'NAMED'));
    // two rounds right after each other read the same line
    const placed = [...w.round(2), ...w.round(2), ...w.round(2)];
    assert.equal(placed[0], 'NAMED');
    assert.equal(new Set(placed).size, placed.length);
    for (const id of placed) assert.equal(w.batchesOf(id), 1, `${id} has one body`);
    return { placed };
  }),
  scene('DSP-LINE-LIMITS', 'More urgent goals than the limit, one kind that would fill the front, and ordinary goals that must not starve', async (w, root) => {
    const p = (await import('../../../kit/dispatch/fleet-line.js')).loadFleetLinePolicy(join(import.meta.dir, '../../../..'), w.state);
    const kindOf = (id: string) => id.replace(/-\d+$/, '');
    // E1 more named goals than front_max: the line keeps front_max of them, and they go in the line's order
    w.add(...many(w, 'IMPL-P1', 'implement', 10, 900, { priority: 'P1' }), ...many(w, 'URGENT', 'implement', 12, 1, { priority: 'P1' }));
    w.name(0, ...Array.from({ length: 12 }, (_, i) => `URGENT-${i}`));
    assert.equal(w.line().front.length, p.frontMax);
    const named: string[] = []; for (let i = 0; i < p.frontMax; i++) named.push(...w.round(1));
    assert.deepEqual(named, Array.from({ length: p.frontMax }, (_, i) => `URGENT-${i}`));
    await w.tick(2);   // the answer came back: the front is free again
    assert.deepEqual(w.line().front, []);
    // E2 ten green-proof goals wait longest and all of them «unblock». They take their kind's places and no more while those run; new P0 work gets the others.
    const k = world(root, 'kinds');
    k.add(...many(k, 'SIM-SCENE', 'sim-scene', 10, 500), ...many(k, 'IMPL-P0', 'implement', 10, 300), ...many(k, 'IMPL-P1', 'implement', 10, 900, { priority: 'P1' }));
    await k.tick(0);
    const cap = p.boardP0.perKind['sim-scene']!, capNew = p.boardP0.perKind['implement']!;
    const next: string[] = []; for (let i = 0; i < cap + capNew; i++) next.push(...k.round(1 + i));
    assert.deepEqual([next.filter(id => kindOf(id) === 'SIM-SCENE').length, next.filter(id => kindOf(id) === 'IMPL-P0').length], [cap, capNew], next.join(' '));
    // E3 one of them ends: the next of its kind gets the freed front place
    k.end(next.find(id => kindOf(id) === 'SIM-SCENE')!);
    assert.deepEqual(k.round(30).map(kindOf), ['SIM-SCENE']);
    // E4 ordinary goals do not starve: in one round with six seats the rule's goals hold their share of the places and the rest of the line gets the others
    const o = world(root, 'share');
    o.add(...many(o, 'SIM-SCENE', 'sim-scene', 2, 500), ...many(o, 'IMPL-P0', 'implement', 4, 300), ...many(o, 'OLD-P1', 'implement', 10, 900, { priority: 'P1' }));
    await o.tick(0);
    const six = o.round(1, 6);
    assert.equal(six.length, 6, six.join(' '));
    assert.equal(six.filter(id => kindOf(id) === 'OLD-P1').length, 2, `the rest of the line keeps its places: ${six.join(' ')}`);
    return { named, next, six };
  }),
  scene('DSP-LINE-HOLDS-STAND', 'An urgent goal under a hold of a person, or one whose rights check refuses it, is not placed by the line', async (w) => {
    const { addGoalHold } = await import('../../../kit/fleet-conductor/graph-nodes.js');
    w.add(...many(w, 'IMPL', 'implement', 4, 100, { priority: 'P1' }), w.row('HELD', 'implement', 1, { priority: 'P1' }), w.row('LAND-REPAIR-501', 'land-repair', 1, { priority: 'P1' }));
    const held = addGoalHold({ dir: w.dir, now: at(0) }, { cell: 'HELD', why: 'a person reads it first', owner: 'DIRECTOR', release: { kind: 'at', at: at(600).toISOString() }, expiresAt: at(600).toISOString() });
    assert.ok(held.ok, JSON.stringify(held));
    // E1 a person's hold: named for the front, and still not placed
    // E2 a repair of somebody's pull request that the fleet may not touch (nobody answered for its branch): named, and still refused
    w.name(1, 'HELD', 'LAND-REPAIR-501');
    assert.deepEqual([...w.round(2), ...w.round(3)], ['IMPL-0', 'IMPL-1']);
    assert.deepEqual([w.ledger().goals['HELD']!.status, w.ledger().goals['LAND-REPAIR-501']!.status], ['verified', 'verified']);
    const refused = Object.fromEntries(w.answer().refused.map(x => [x.id, x.code]));
    assert.deepEqual([refused['HELD'], refused['LAND-REPAIR-501']], ['goal-hold', 'repair-refused']);
    return { refused };
  }),
  scene('DSP-LINE-ASKS-FOR-SERVERS', 'A front goal that finds every server full more than three rounds in a row asks GUARDIAN for servers, once', async (w) => {
    w.add(w.row('JUDGE-EVIDENCE-A', 'judge-evidence', 10), w.row('IMPL', 'implement', 100, { priority: 'P1' }));
    await w.tick(0);
    for (let i = 1; i <= 3; i++) { assert.deepEqual(w.round(i, 0), []); assert.equal(w.w.asks.length, 0, `round ${i}`); }
    assert.equal(w.answer().refused.find(x => x.id === 'JUDGE-EVIDENCE-A')?.code, 'host-room');
    w.round(4, 0);
    assert.equal(w.w.asks.length, 1);
    assert.match(w.w.asks[0]!.why, /fleet-line/);
    for (let i = 5; i <= 8; i++) w.round(i, 0);
    assert.equal(w.w.asks.length, 1, 'asked once while it lasts');
    assert.deepEqual(w.events('line-servers-asked').map(e => [e.goals, e.to, e.written]), [[['JUDGE-EVIDENCE-A'], 'GUARDIAN', true]]);
    // a seat comes: it is placed, and the count starts again
    assert.deepEqual(w.round(9, 1), ['JUDGE-EVIDENCE-A']);
    return { asks: w.w.asks };
  }),
  scene('DSP-LINE-RELAY-FIRST', 'A goal whose spot was taken back goes on before anything the line puts in front', async (w) => {
    w.add(w.row('RELAY', 'implement', 3, { priority: 'P1', takenBack: { host: 'spot-gone', at: at(-3).toISOString() } } as never), w.row('NAMED', 'implement', 1, { priority: 'P1' }), w.row('JUDGE-EVIDENCE-A', 'judge-evidence', 50));
    await w.tick(0); w.name(0, 'NAMED');
    const order = [...w.round(1), ...w.round(1), ...w.round(1)];
    assert.deepEqual(order, ['RELAY', 'NAMED', 'JUDGE-EVIDENCE-A']);
    return { order };
  }),
  scene('DSP-LINE-OLD-AND-NEW', 'A fleet of the last version next to a new line, and a new fleet next to a line of another version', async (w) => {
    w.add(...many(w, 'IMPL', 'implement', 5, 100, { priority: 'P1' }), w.row('NAMED', 'implement', 1, { priority: 'P1' }));
    // E1 a line of a later contract: this build does not guess at it. Its own order, and it says the line is not one it reads.
    const until = at(90).toISOString();
    mkdirSync(w.dsp, { recursive: true });
    writeFileSync(join(w.dsp, LINE_FILE), JSON.stringify({ contract: 'fleet-line@2', at: at(0).toISOString(), until, by: 'DSP', lanes: [{ first: ['NAMED'] }] }));
    assert.deepEqual(w.round(1), ['IMPL-0']);
    assert.equal(w.answer().line_state, 'absent');
    // E2 this contract with fields a later DSP added: the known part is used, the rest is left alone
    writeFileSync(join(w.dsp, LINE_FILE), JSON.stringify({ contract: 'fleet-line@1', at: at(1).toISOString(), until, by: 'DSP', shares: { repair: 0.4 }, front: [{ id: 'NAMED', rule: 'longest-wait', until, weight: 3 }], rules: [{ rule: 'board-p1', max: 3, share: 1 }, { rule: 'board-p0', max: 'many' }] }));
    assert.deepEqual(w.round(2), ['NAMED']);
    assert.equal(w.answer().line_state, 'fresh');
    // E3 a fleet of the last version reads no line: its files are untouched by the line, and the ledger it leaves is one this build places from
    const old = world(join(w.state, '..'), 'old');
    old.add(...many(old, 'IMPL', 'implement', 3, 100, { priority: 'P1' }), old.row('NAMED', 'implement', 1, { priority: 'P1' }));
    old.name(0, 'NAMED');
    const before = readFileSync(join(old.dsp, LINE_FILE), 'utf8');
    const l = old.ledger(); l.goals['IMPL-0']!.status = 'placed'; l.goals['IMPL-0']!.batch = 'fc-old'; (l.batches as Record<string, unknown>)['fc-old'] = { id: 'fc-old', host: 'host-1', goals: ['IMPL-0'], state: 'placed', at: at(0).toISOString() }; old.save(l);   // what the old fleet did, in its own order
    assert.equal(readFileSync(join(old.dsp, LINE_FILE), 'utf8'), before);
    assert.deepEqual(old.round(1), ['NAMED']);   // the new fleet takes over the same ledger and the same line
    return {};
  }),
  scene('DSP-LINE-ROUND-TIME', 'With 1,700 goals waiting, a placing round with the line takes no longer than one without', async (w, root) => {
    const fill = (x: ReturnType<typeof world>) => x.add(...many(x, 'MAIN-WORK', 'implement', 700, 2000), ...many(x, 'SIM-SCENE', 'sim-scene', 500, 1500), ...many(x, 'P1-WORK', 'implement', 500, 3000, { priority: 'P1' }));
    const bare = world(root, 'bare'); fill(bare); fill(w);
    await w.tick(0); w.name(0, 'P1-WORK-499');
    const time = (x: ReturnType<typeof world>) => { const took: number[] = []; for (let i = 0; i < 7; i++) { const t = performance.now(); x.round(1 + i, 1); took.push(performance.now() - t); } return took.sort((a, b) => a - b)[3]!; };   // the median of seven rounds that each fill one seat
    const warm = world(root, 'warm'); fill(warm); time(warm);   // warm the code before measuring
    const withLine = time(w), without = time(bare);
    assert.equal(w.answer().line_state, 'fresh');
    assert.equal(w.w.launched[0], 'P1-WORK-499');   // the named goal out of 1,700 is the first that starts
    // not-policy: a quarter above the same rounds without a line, plus 50 ms for the answer file, is the noise of one machine
    assert.ok(withLine <= without * 1.25 + 50, `with the line ${withLine.toFixed(0)} ms, without ${without.toFixed(0)} ms`);
    return { withoutMs: Math.round(without), withLineMs: Math.round(withLine) };
  }),
];
