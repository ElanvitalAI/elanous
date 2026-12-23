// ONE-PLACER — while the refill is alive, a round of the conductor places nothing itself, so the two do not hold the ledger in turn for the same
// goals. With no sign of the refill the round places as before.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill, REFILL_FILE } from '../../../kit/fleet-conductor/refill.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'ONE-PLACER';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'Only the refill places goals while it is alive, and the round takes over when it is not',
  async run(ctx) {
    const make = async (name: string) => { const w = await world(join(ctx.universeRoot, name), { 1: { branch: 'fleet/a' } }); const d: ConductorDeps = { ...w.d(), deferLaunch: false };
      const look = (text: string | null) => { if (text !== null) writeFileSync(join(d.dir, REFILL_FILE), text); };
      return { w, d, look, ago: (sec: number) => JSON.stringify({ at: new Date(+d.now - sec * 1000).toISOString(), run: 'refill-x', room: {}, left: [], more: false, tried: [] }),
        said: () => readFileSync(join(d.dir, 'events.jsonl'), 'utf8').includes('"place-left-to-refill"') }; };
    // C1 the refill looked a moment ago: the round starts nothing and says so, the goal stays in line, and the refill starts it once.
    const a = await make('alive'); a.look(a.ago(20));
    const left = await runConductorNode('place', a.d);
    assert.deepEqual([left.outcome, a.w.launches.length, a.w.row('LAND-REPAIR-1').status, a.said()], ['none', 0, 'verified', true], JSON.stringify(left));
    const filled = await nodeRefill(a.d);
    await runConductorNode('place', a.d);
    assert.deepEqual(a.w.launches.flatMap(x => x.goals.map(g => g.id)), ['LAND-REPAIR-1'], JSON.stringify(filled));
    // E1 no sign of the refill for a window and its wait, no file, or a file that cannot be read: the round places.
    const { loopSec, turnWaitSec } = a.d.policy.refill, silent = loopSec + turnWaitSec + 1;
    for (const [name, text] of [['old', a.ago(silent)], ['none', null], ['torn', '{"at":'], ['no-time', '{"at":"soon"}'], ['far-ahead', a.ago(-3600)]] as const) {
      const b = await make(name); b.look(text);
      await runConductorNode('place', b.d);
      assert.deepEqual([b.w.launches.length, b.said()], [1, false], name);
    }
    return { ok: true };
  },
}];
