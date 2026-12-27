import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { chunkRows } from '../../../kit/fleet-conductor/lend-policy.js';
import { runCommandGrid } from './world.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-GOES-ON', title: 'The command and the fleet continue through failures', async run(ctx) {
  try {
    const seen = await runCommandGrid(ctx.universeRoot, ctx.seed);
    const dir = join(ctx.universeRoot, `gg-sixty-${ctx.seed}`, 'state/loop-agents/fleet-conductor'), rows = chunkRows(readLedger({ dir }));
    assert.equal(seen.cells, 60); assert.ok(seen.minutes >= 120, 'the board is observed for two hours');
    for (const event of ['server-gone', 'brain-out', 'hq-restarts']) assert.ok(seen.events.some(e => e.what === event), event);
    assert.match(seen.events.find(e => e.what === 'hq-restarts')!.on, /[1-9]\d* chunks active/u, 'HQ stops while a chunk runs');
    assert.ok(rows.length >= 2, 'the command lent several chunks'); assert.ok(seen.captains > 0 && seen.bodies > 0 && seen.stamped > 0, 'captains and bodies worked and the door stamped'); assert.ok(seen.restarts > 0 && seen.hqEpochs.length > 1, 'the next HQ process resumed after interruption');
    const completed = rows.flatMap(r => Object.keys(r.ended ?? {})); assert.equal(new Set(completed).size, completed.length, 'no completed cell twice'); assert.equal(completed.length, seen.cells, 'every cell ended with a result'); for (const row of rows.filter(r => r.end && r.end.results < r.end.pieces)) assert.ok(rows.some(next => Date.parse(next.at) > Date.parse(row.end!.at) && Object.keys(row.goals).some(g => g in next.goals)), 'unfinished work is retried');
    const active = rows.filter(r => !r.end).flatMap(r => Object.keys(r.goals)); assert.equal(new Set(active).size, active.length, 'no cell in two running chunks');
    assert.deepEqual(seen.broken, [], 'no false green, duplicate, lost work, capacity violation or endless wait');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the command did not continue', diff: saw(error) }; }
} }];
