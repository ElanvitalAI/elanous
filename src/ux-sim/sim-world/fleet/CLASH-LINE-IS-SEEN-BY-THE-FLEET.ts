// CLASH-LINE-IS-SEEN-BY-THE-FLEET — a check server solves the clash of a pull request and pushes to its branch; a fleet repair of the same one does too.
// The line already left a pull request to a fleet repair at work. The fleet did not know of the line, so the second push was lost with its whole run.
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { clashesUnderWay } from '../../../worker/assign.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CLASH-LINE-IS-SEEN-BY-THE-FLEET', MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A fleet repair starts on no pull request whose clash a check server is solving, and starts once that is over',
  async run(ctx) {
    const w = await world(ctx.universeRoot, { 1: { branch: 'fleet/p1' }, 2: { branch: 'fleet/p2' } }), state = join(ctx.universeRoot, 'state'), now = w.d().now.getTime();
    const say = (pr: number, event: string, ageMin: number) => appendFileSync(join(state, 'land-graph', 'head-moves.jsonl'), JSON.stringify({ at: now - ageMin * MIN, observed: now, pr, head: 'a'.repeat(40), event }) + '\n');
    const place = async () => { const d = w.d(), was = w.launches.length; Object.assign(d.ports, { hosts: () => ['worker-1', 'worker-2'], clashesUnderWay: () => clashesUnderWay(state, now) });
      const r = await runConductorNode('place', { ...d, deferLaunch: false }); return { r, ids: w.launches.slice(was).flatMap(x => x.goals.map(g => g.id)) }; };
    say(2, 'queued', 3); say(2, 'submitted', 2);
    const first = await place(); assert.deepEqual(first.ids, ['LAND-REPAIR-1'], w.log().slice(-1500));
    const alone = await place(); assert.deepEqual([alone.ids, alone.r.outcome], [[], 'none']); // only the one that is being solved is left
    say(2, 'attempt', 1); say(2, 'retry', 1);
    assert.deepEqual((await place()).ids, ['LAND-REPAIR-2'], w.log().slice(-1500));

    // a row nobody ended is not believed for ever, a torn row hides nothing else, and a host without the record holds nobody
    say(7, 'submitted', 61); say(8, 'submitted', 5); appendFileSync(join(state, 'land-graph', 'head-moves.jsonl'), '{"pr": 9, "ev\n'); say(10, 'submitted', 5); say(10, 'success', 4); // not-policy: fixture PR numbers and minutes
    assert.deepEqual([...clashesUnderWay(state, now)], [8]);
    assert.equal(clashesUnderWay(join(state, 'none'), now).size, 0);
    // source: 내부 문서 `SIMKIT` — exercise the real reader on the requested 10 MB ledger.
    const old = JSON.stringify({ at: now - 2 * 60 * MIN, pr: 99, event: 'submitted', padding: 'x'.repeat(20) }) + '\n';
    const ledger = join(state, 'land-graph', 'head-moves.jsonl');
    writeFileSync(ledger, old.repeat(Math.ceil(10_000_000 / old.length)));
    say(8, 'submitted', 5);
    const start = performance.now(), active = clashesUnderWay(state, now), elapsed = performance.now() - start;
    assert.deepEqual([...active], [8]);
    // source: 내부 문서 `SIMKIT` — the cell requires 20 ms on a 10 MB log.
    assert.ok(elapsed < 20, `10 MB clashesUnderWay took ${elapsed.toFixed(2)} ms`);
    ctx.recorder.event('clash-line-is-seen', { waited: 1, started: 2 }); // not-policy: the two fixtures above
    return { ok: true };
  },
}];
