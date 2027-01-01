// REPAIRS-TAKE-TURNS — 12-24 12:20: 466 repairs waited in the order they came, 62 of them behind one that had failed with the same single word, 49 for
// pull requests that were closed, and most said «the server is being cleaned» when they needed a server with a GitHub login.
// Real: the round, the reading of the pull request, git. Synthetic: the list of pull requests and the clock.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFactReader } from '../../../kit/fleet-conductor/goal-facts.js';
import { reviveCardedGoal, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lightFirst, repairLine } from '../../../kit/fleet-conductor/light-repair.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

type Goals = Record<string, Record<string, unknown>>;
/** One round `hours` after the branches were last moved. The production list has no login on any server. */
async function round(root: string, prs: Parameters<typeof world>[1], hours: number, o: { hosts?: number; change?: (goals: Goals, ledger: { batches?: Record<string, unknown> }) => void; ports?: Partial<ConductorPorts>; listed?: (n: number) => boolean } = {}) {
  const w = await world(root, prs, undefined, 0), read: number[] = [], path = join(w.d().dir, 'ledger.json'), now = new Date(Date.now() + hours * 3_600_000);
  const l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Goals; batches?: Record<string, unknown> }; o.change?.(l.goals, l); writeFileSync(path, JSON.stringify(l));
  const d = () => { const x = w.d(), facts = x.ports.repairFacts!; return { ...x, now, deferLaunch: false, ports: { ...x.ports,
    hosts: () => Array.from({ length: o.hosts ?? 1 }, (_, i) => `worker-${i + 1}`), githubLogin: () => false, repairFacts: t => { read.push(t.pr); return facts(t); },
    openPrs: () => Object.keys(prs).map(Number).filter(n => o.listed?.(n) ?? true).map(n => { const v = x.ports.prView(n)!; return { number: n, state: v.state, isDraft: true, headRefOid: v.head, headRefName: v.branch, baseRefName: v.base, title: v.title, body: '',
      labels: (v.labels ?? []).map(name => ({ name })), isCrossRepository: false, files: [] }; }) as never, ...o.ports } satisfies ConductorPorts }; };
  await runConductorNode('place', d());
  const log = () => readFileSync(join(d().dir, 'events.jsonl'), 'utf8');
  return { w, d, read, log, sent: w.launches.map(x => x.goals[0]!.id) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIRS-TAKE-TURNS',
  title: 'Waiting repairs start in the order of the release, one that lost twice comes last, and each says what it waits for',
  async run({ universeRoot }) {
    const at = (name: string) => join(universeRoot, name), ID = 'LAND-REPAIR-1';
    // One server, so two are read: what the release asks for, then the newest red. One that lost twice comes after all others.
    const many = Object.fromEntries([1, 2, 3, 4].map(n => [n, { branch: `fleet/p${n}`, title: n === 2 ? 'fleet: a part (CELL-ONE)' : 'fleet: a part' }]));
    const order = await round(at('order'), many, 7, { ports: { roster: () => ['CELL-ONE'] }, change: g => {
      for (const n of [1, 2, 3, 4]) g[`LAND-REPAIR-${n}`]!.at = `2026-12-23T00:00:0${n}.000Z`;
      g['LAND-REPAIR-4']!.previousRepairs = [{ status: 'failed' }, { status: 'carded' }];
    } });
    assert.deepEqual([order.read.slice(0, 2), order.sent[0]], [[2, 3], 'LAND-REPAIR-2'], order.log().slice(-1500));
    // The red counts, not the day the goal was written: 1 is the oldest goal with the newest red, and 3 is no nearer for being the fleet's own.
    const red = await round(at('red'), many, 7, { change: g => {
      for (const n of [1, 2, 3, 4]) g[`LAND-REPAIR-${n}`]!.at = `2026-12-23T00:00:0${n}.000Z`;
      Object.assign(g['LAND-REPAIR-1']!, { redAt: '2026-12-23T09:00:00.000Z' }); g['LAND-REPAIR-3']!.ownPrRefused = 'its pregate is red';
    } });
    assert.deepEqual([red.read.slice(0, 2), red.sent[0]], [[1, 4], 'LAND-REPAIR-1'], red.log().slice(-1500));

    // Of every four one is the oldest that can start, though newer reds stand before it. With one of the old ones at work already it is the others' turn,
    // and one that lost twice has no turn for its age.
    const six6 = Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [n, { branch: `fleet/p${n}`, title: 'fleet: a part' }]));
    const turn = async (name: string, change?: (g: Goals) => void) => (await round(at(name), six6, 7, { change: (g, l) => {
      for (const n of [1, 2, 3, 4, 5, 6]) g[`LAND-REPAIR-${n}`]!.at = `2026-12-23T00:00:0${n}.000Z`;
      l.batches = {}; for (const n of [4, 5, 6]) { Object.assign(g[`LAND-REPAIR-${n}`]!, { status: 'placed', batch: `B${n}` });
        l.batches[`B${n}`] = { id: `B${n}`, host: 'worker-1', kind: 'subagent', at: new Date().toISOString(), state: 'placed', goals: [`LAND-REPAIR-${n}`] }; }
      change?.(g);
    } })).sent[0];
    assert.deepEqual([await turn('age'), await turn('age-had', g => { g['LAND-REPAIR-5']!.oldestTurn = true; }), await turn('age-lost', g => { g['LAND-REPAIR-1']!.previousRepairs = [{ status: 'failed' }, { status: 'carded' }]; })],
      ['LAND-REPAIR-1', 'LAND-REPAIR-3', 'LAND-REPAIR-2']);

    // The pull request is closed: the repair is over. One that GitHub still calls open stays, though the list does not have it.
    const shut = await round(at('shut'), { 1: { branch: 'fleet/one', state: 'CLOSED' }, 2: { branch: 'fleet/two' } }, 7, { listed: () => false });
    assert.deepEqual([shut.w.row(ID).status, shut.w.row('LAND-REPAIR-2').status !== 'done'], ['done', true], shut.log().slice(-1500));
    // Lost twice stays behind also where a light body could take it at once and another needs the server with the login.
    const rows = [1, 2, 3, 4].map(n => order.w.row(`LAND-REPAIR-${n}`)), turns = lightFirst(repairLine(order.d(), rows), id => /-[34]$/u.test(id)).map(g => g.id.at(-1));
    assert.deepEqual([turns[0], turns[3]], ['3', '4']);
    // Opened again for a new red: its old red says nothing about when.
    const again = await round(at('again'), { 1: { branch: 'fleet/one' } }, 7, { hosts: 0, change: g => Object.assign(g[ID]!, { status: 'carded', route: 'goal', redAt: '2026-12-01T00:00:00.000Z' }) });
    reviveCardedGoal(again.d(), ID, 'OP', () => 'b'.repeat(40));
    assert.deepEqual([again.w.row(ID).redAt, again.w.row(ID).at], [undefined, again.d().now.toISOString()], again.log().slice(-1500));
    // Three owners whose comment GitHub never takes do not keep a fourth from hearing.
    const heard: number[] = [], tell = await round(at('tell'), { 1: { branch: 'fleet/one' } }, 7, { hosts: 0, ports: { headTimes: () => new Map(), prComment: n => { heard.push(n); return n === 4; } } }), box = join(tell.d().dir, 'idle-untold');
    mkdirSync(box, { recursive: true }); heard.length = 0;
    for (const n of [1, 2, 3, 4]) writeFileSync(join(box, `${n}.json`), JSON.stringify({ pr: n, at: new Date(+tell.d().now - 3_600_000 + n).toISOString(), text: 'moved' }));
    await runConductorNode('place', tell.d()); await runConductorNode('place', tell.d());
    assert.deepEqual([heard.includes(4), existsSync(join(box, '4.json')), existsSync(join(box, '1.json'))], [true, false, true], tell.log().slice(-1500));
    // Five that GitHub calls open stand before a closed one: the second round comes to it.
    const six = await round(at('six'), Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [n, { branch: `fleet/p${n}`, ...(n === 6 ? { state: 'CLOSED' } : {}) }])), 7, { listed: () => false, hosts: 0 });
    assert.notEqual(six.w.row('LAND-REPAIR-6').status, 'done'); await runConductorNode('place', six.d());
    assert.equal(six.w.row('LAND-REPAIR-6').status, 'done', six.log().slice(-1500));
    // A piece of a repair names its pull request too (12-30: 42 «LAND-REPAIR-58164-CLASH-1227» stood in the line for up to four days). What a merged one left
    // to do is still to do, and so is the piece of an open one.
    const pieces = ['LAND-REPAIR-1-CLASH-1227', 'LAND-REPAIR-1-CLASH-1227-REST-REMAINING', 'LAND-REPAIR-2-CLASH-1227', 'LAND-REPAIR-2-REST-REMAINING', 'LAND-REPAIR-3-CLASH-1227', 'LAND-REPAIR-BATCH-1'];
    const parts = await round(at('parts'), { 1: { branch: 'fleet/one', state: 'CLOSED' }, 2: { branch: 'fleet/two', state: 'MERGED' }, 3: { branch: 'fleet/three' } }, 7, { listed: () => false, hosts: 0, change: g => {
      for (const id of pieces) g[id] = { ...g[ID], id, title: id };
    } });
    assert.deepEqual(pieces.map(id => parts.w.row(id).status === 'done'), [true, true, true, false, false, false], parts.log().slice(-1500));
    assert.match(parts.w.row(pieces[0]!).summary ?? '', /^#1 is CLOSED/u);
    // A running batch holds the same files: the repair of a closed pull request is over all the same.
    const busy = await round(at('busy'), { 1: { branch: 'fleet/one', state: 'CLOSED' }, 2: { branch: 'fleet/two' } }, 7, { listed: n => n === 2, change: (g, l) => {
      Object.assign(g['LAND-REPAIR-2']!, { status: 'placed', batch: 'B', files: ['src/part.py'] }); g[ID]!.files = ['src/part.py'];
      l.batches = { B: { id: 'B', host: 'worker-1', kind: 'child-harness', at: new Date().toISOString(), state: 'placed', goals: ['LAND-REPAIR-2'] } };
    } });
    assert.equal(busy.w.row(ID).status, 'done', busy.log().slice(-1500));
    // «held» says where two pull requests stand, not one failure that they share; neither does the name of the red step, nor «proof only». A broken test still is one.
    const facts = goalFactReader({ failureFacts: () => new Map(['held', 'held', 'a.test.ts > one', 'a.test.ts > one', 'The gate of #50085 is red: baseline-ratchets-red', 'The gate of #50739 is red: baseline-ratchets-red', 'changed-tsc exit 1', 'changed-tsc exit 1', 'proof only: PART-50085 asks for a repair and this changes no product line.', 'proof only: PART-50739 asks for a repair and this changes no product line.'].map((line, i) => [`LAND-REPAIR-${i + 1}`, { status: 'routed', line, ref: String(i + 1), goalId: `LAND-REPAIR-${i + 1}` }])) as never });
    const cause = (n: number) => facts.cause(`LAND-REPAIR-${n}`);
    assert.deepEqual([cause(1) === cause(2), cause(3) === cause(4), cause(5) === cause(6), cause(7) === cause(8), cause(9) === cause(10)], [false, true, false, false, false]);
    // A repair that only a server with a login may do says so.
    const seat = await round(at('seat'), { 1: { branch: 'UX/one' } }, 0), wait = seat.w.row(ID).wait;
    assert.equal(wait?.code, 'repair-refused', seat.log().slice(-1500));
    assert.equal(wait!.why, 'only a server with a GitHub login may repair it: the owner may still be working on the branch');
    return { ok: true };
  },
}];
