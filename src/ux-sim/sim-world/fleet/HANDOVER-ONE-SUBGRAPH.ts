// HANDOVER-ONE-SUBGRAPH — a parent graph includes `kind: subgraph · call: handover@1`. A body is cut in the middle of ten steps and its work goes on in
// the next one, on the shipped unit with real commits and folders. Never two bodies, never a late writer, never a cut in a payment or a deletion.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { folderStore, handoverHandlers, saveWork, savedFor, type HandoverPorts, type HandoverResult, type HandoverRow, type Leaving, type SavedWork } from '../../../kit/handover/index.js';
import type { SimWorldScenario } from '../types.js';

/** Any graph with bodies: `body` says which work leaves, the unit moves it. */
const PARENT = `graph_id: sim-bodies
version: 1
entry_node: body
terminal_nodes: [done, failed]
nodes:
  - { node_id: body, kind: agent, recipe: 'handler:sim-body', max_visits: 1 }
  - { node_id: handover, kind: subgraph, recipe: none, call: handover@1, max_visits: 1, budget: { inner_steps: 12 }, contract: { inputs: [work, saved, leaving, turn], tools: none, outputs: [result, evidence] }, input: { work: '$body.result.work', saved: '$body.result.saved', leaving: '$body.result.leaving', turn: '$body.result.turn' } }
${['done', 'failed'].map(n => `  - { node_id: ${n}, kind: gate, recipe: none, max_visits: 1 }`).join('\n')}
edges:
  - { from: body, on: outcome, map: { cut: handover } }
  - { from: handover, on: outcome, map: { moved: done, waits: done, fresh: done, person: done } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDOVER-ONE-SUBGRAPH',
  title: 'A graph includes handover@1: the work of a body that is cut goes on in one other body, from the saved commit',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'saved'), graphs = join(ctx.universeRoot, 'graphs'); for (const d of [repo, graphs]) mkdirSync(d, { recursive: true });
    const unit = join(graphs, 'units'); mkdirSync(unit); writeFileSync(join(graphs, 'recipes.yaml'), '{}\n'); writeFileSync(join(unit, 'recipes.yaml'), '{}\n'); writeFileSync(join(graphs, 'sim-bodies.yaml'), PARENT);
    writeFileSync(join(unit, 'handover.yaml'), readFileSync(join(import.meta.dir, '../../../../graphs/units/handover.yaml')));   // the shipped unit, as it is
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', ...a], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    const step = (n: number) => { writeFileSync(join(repo, `step-${n}`), `${n}`); git('add', '-A'); git('commit', '-qm', `step ${n}`); return git('rev-parse', 'HEAD'); };
    const after = (a: string, b: string) => { try { git('merge-base', '--is-ancestor', a, b); return true; } catch { return false; } };
    const base = step(0), store = folderStore(dir), work = 'piece-1', T0 = 1_000_000;
    // The first body does eight of ten steps. It saves after each one, and is cut before the ninth.
    let head = base; for (let n = 1; n <= 8; n++) { head = step(n); assert.deepEqual(saveWork(store, { work, base, head, turn: 1, at: n, note: { plan: 'ten steps', tried: ['bun test → it failed once'] } }), { ok: true }); }
    let now = T0, over = false, free = 1, owner = 1, mid: string | null = null; const bodies: { place: string; from: string; turn: number }[] = [], rows: HandoverRow[] = [], back: string[] = [];
    const ports = (more: Partial<HandoverPorts<string>>): HandoverPorts<string> => ({
      now: () => now, midStep: () => mid, receive: s => after(base, s.head), ended: () => over, place: () => free > 0 ? (free--, 'place-2') : null, letGo: p => { free++; back.push(p); },
      own: a => owner === a.turn ? ++owner : null, start: (place, s, turn) => { now += 40_000; bodies.push({ place, from: s.head, turn }); return true; }, record: r => { rows.push(r); }, ...more });
    /** One cut, as the parent graph walks it. */
    const cut = async (more: Partial<HandoverPorts<string>> = {}, given: { saved?: SavedWork | null; leaving?: Partial<Leaving> } = {}): Promise<HandoverResult & { exit: string }> => {
      const saved = given.saved === undefined ? savedFor(store, { work, base }, after) : given.saved;
      const run = await runGraph(join(graphs, 'sim-bodies.yaml'), { madeByUs: true, quiet: true, deps: { root: join(ctx.universeRoot, 'runs'), inProcessHandlers: { ...handoverHandlers(ports(more)),
        'sim-body': async () => ({ ok: true, outcome: 'cut', result: { work, saved, leaving: { why: 'its server is taken back', since: T0, secondsLeft: 30, ...given.leaving }, turn: 1 }, evidence: {} }) } } });
      const call = run.unitCalls?.at(-1), end = run.nodes.find(n => n.nodeId === call?.node); assert.ok(end?.ok, `the unit did not end: ${end?.error ?? run.status}`);
      const said = JSON.parse(String(end.output)) as { outcome: string; result: HandoverResult }; return { exit: said.outcome, ...said.result };
    };

    // E1 the old body may still work: nothing starts, no turn and no place is taken
    let r = await cut(); assert.deepEqual([r.exit, r.why, bodies.length, owner, free], ['waits', 'the old body may still work', 0, 1, 1]); over = true;
    // E2 a payment or a deletion is not cut
    mid = 'payment'; r = await cut(); assert.deepEqual([r.exit, r.why], ['waits', 'in the middle of a step that is not cut: payment']); mid = null;
    // E3 HQ has not got the commit · no place · the next body did not start: the place goes back
    assert.equal((await cut({ receive: () => false })).why, 'HQ does not have its commit yet'); free = 0; assert.equal((await cut()).why, 'no place is free'); free = 1;
    r = await cut({ own: () => 2, start: () => 'the server refused' }); assert.deepEqual([r.exit, free, back.length, bodies.length], ['waits', 1, 1, 0]);
    // C1 it goes on in one other body, from the saved commit, within 90 seconds, and repeats none of the eight steps
    r = await cut(); assert.deepEqual(r, { exit: 'moved', mine: true, turn: 2, from: head, resumed: true, ms: 40_000, why: 'its server is taken back' }); assert.ok(r.ms < 90_000);
    assert.deepEqual(bodies, [{ place: 'place-2', from: head, turn: 2 }]); assert.equal(git('ls-tree', '--name-only', bodies[0]!.from).split('\n').length - 1, 8);
    // C2 a second run for the same cut finds it taken: no second body, and its place goes back
    free = 1; r = await cut(); assert.deepEqual([r.exit, r.mine, r.why, bodies.length, free], ['moved', false, 'another run has it', 1, 1]);
    // C3 nothing was saved: the old body is over, the turn is ours, and the parent begins again. No place is taken.
    owner = 1; r = await cut({}, { saved: null }); assert.deepEqual([r.exit, r.mine, r.turn, r.resumed, bodies.length, free], ['fresh', true, 2, false, 1, 1]);
    // E4 nobody knows whether it started: a person, no second start, and the place stays taken
    owner = 1; r = await cut({ start: () => { throw new Error('the line was cut'); } }); assert.deepEqual([r.exit, free], ['person', 0]); free = 1;
    // E5 handed over three times, or waiting for six hours: a person
    owner = 1; assert.equal((await cut({}, { leaving: { moves: 3 } })).exit, 'person'); assert.equal((await cut({}, { leaving: { since: now - 6 * 3_600_000 } })).exit, 'person'); assert.equal(bodies.length, 1);
    // E6 the first body comes back late: turn 1 may not write any more, and what turn 2 saved stands
    const later = step(9); assert.deepEqual(saveWork(store, { work, base, head: later, turn: 2, at: 20 }), { ok: true });
    assert.ok('no' in saveWork(store, { work, base, head, turn: 1, at: 30 })); assert.equal(store.read(work)!.head, later);
    // E7 saved work that did not grow out of this start, or of another start, is none
    git('checkout', '-q', '--orphan', 'other'); const alien = step(20), put = (x: Partial<SavedWork>) => store.write({ work: 'piece-2', base, head: alien, turn: 1, at: 1, ...x }), found = () => savedFor(store, { work: 'piece-2', base }, after);
    put({}); assert.equal(found(), null); put({ base: alien, head }); assert.equal(found(), null); put({ head }); assert.equal(found()!.head, head);
    // E8 a key in a note is not written down, and a name cannot leave the folder
    const key = ['ghp', '_', 'a'.repeat(36)].join(''); saveWork(store, { work: 'piece-3', base, head, turn: 1, at: 1, note: { plan: `use ${key}` } }); assert.ok(!readFileSync(join(dir, 'piece-3.json'), 'utf8').includes(key));
    assert.ok('no' in saveWork(store, { work: '../out', base, head, turn: 1, at: 1 }));
    // U1 a graph that includes the unit and says nothing about its bodies: it waits, and says why
    const bare = await runGraph(join(graphs, 'sim-bodies.yaml'), { madeByUs: true, quiet: true, deps: { root: join(ctx.universeRoot, 'bare'), inProcessHandlers: { ...(await import('../../../kit/handover/index.js')).unboundHandover, 'sim-body': async () => ({ ok: true, outcome: 'cut', result: { work, saved: null, leaving: { why: 'x', since: Date.now() }, turn: 1 }, evidence: {} }) } } });
    assert.equal(bare.unitCalls?.at(-1)?.exit, 'waits'); assert.equal(rows.length, 11); ctx.recorder.event('handed over', { rows: rows.map(x => x.exit) });
    return { ok: true };
  },
}];
