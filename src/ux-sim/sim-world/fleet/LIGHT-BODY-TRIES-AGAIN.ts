// LIGHT-BODY-TRIES-AGAIN — one light turn that could not finish a repair put it on the heavier body for ever, and only two servers take that one.
// After a rest it is offered to a light body again; a repair that failed just now stays, and one that touches guarded files stays.
// Real: the conductor's place node, the reading of the change, git. Synthetic: the pull request, the ssh hop.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { world } from './repair-goals-go-to-subagents.js';

const ID = 'LAND-REPAIR-42';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIGHT-BODY-TRIES-AGAIN', title: 'A repair one light turn could not finish is offered to a light body again after a rest',
  async run({ universeRoot, recorder }) {
    const kinds: Record<string, string> = {};
    for (const [name, restedFor, more] of [['rested', 1, {}], ['just-now', -1, {}], ['named', 1, { notLight: 'stays with a person: a.yaml' }]] as const) {
      const w = await world(join(universeRoot, name), { 42: { branch: 'fleet/part-42' } }), d = w.d(), path = join(d.dir, 'ledger.json');
      const l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, GoalRow> };
      const ago = d.policy.placement.lightAgainHours + restedFor;
      Object.assign(l.goals[ID]!, { attempts: 1, isolationLevel: 'L3', childNext: true, progressAt: new Date(+d.now - ago * 3_600_000).toISOString(), why: 'a subagent could not finish it: nothing to ship', ...more });
      writeFileSync(path, JSON.stringify(l));
      kinds[name] = w.placed()[0]?.kind ?? 'none';
    }
    recorder.event('bodies', kinds);
    assert.equal(kinds.rested, 'subagent', JSON.stringify(kinds));
    assert.notEqual(kinds['just-now'], 'subagent', JSON.stringify(kinds));
    assert.notEqual(kinds.named, 'subagent', JSON.stringify(kinds));
    return { ok: true };
  },
}];
