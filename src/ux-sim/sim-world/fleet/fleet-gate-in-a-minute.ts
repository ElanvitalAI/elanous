// FLEET-GATE-IN-A-MINUTE: between two conductor rounds the ship loop starts the gate of a new pull request, reads the answer and makes it ready.
// Real: the ship loop, the gate look, the turn, the pregate, pass and notify nodes, the push of HQ between git repositories (world of
// OWN-PR-CONFLICT-REPAIRS-ITSELF). Synthetic: GitHub's list, the ssh hop and the gate's answer.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateDue, gateLooker } from '../../../kit/fleet-conductor/gate-look.js';
import { shipLoop } from '../../../kit/fleet-conductor/ship-round.js';
import { endTurn, tryTurn } from '../../../kit/fleet-conductor/turn.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { world } from './own-pr-conflict-repairs-itself.js';

const loop = { concurrency: 1, loopSec: 4, everySec: 0.02, ticketStaleSec: 900, retryWaitSec: 240, gateEverySec: 0.1 };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GATE-IN-A-MINUTE', title: 'A pull request meets its gate and is made ready between two conductor rounds',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot; setTestStateRoot(join(root, 'test-state'));
    try {
      // one window of the ship loop, no conductor round: opened, gated once, answered, ready
      const a = world(join(root, 'through'), 'other file');
      a.gates.push = (...prs) => { a.gatePasses(); return Array.prototype.push.apply(a.gates, prs); }; // the gate answers right after it starts
      const r = await shipLoop(a.deps, loop, gateLooker(a.deps));
      const through = [a.goal('CELL')!.status, a.gates.join(), a.row()!.state, a.readied.join(), r.outcome, /"kind":"pass-handled"/.test(a.log())];
      // the full round has the turn: nothing is done, and the next look after it does the work
      const b = world(join(root, 'busy'), 'other file'); await b.ship();
      const base = b.deps(), look = gateLooker(() => ({ ...b.deps(), policy: { ...base.policy, ship: { ...base.policy.ship, gateHoldSec: 1 } } }));
      if (!tryTurn(base)) throw Error('the round could not take the turn');
      const during = [await look(), b.gates.length]; endTurn(base);
      const busy = [...during, await look(), b.gates.join()];
      // an older conductor that holds the ledger for its whole run is left alone too
      const c = world(join(root, 'locked'), 'other file'); await c.ship();
      writeFileSync(join(c.dir, 'conductor.lock'), JSON.stringify({ run: 'old', at: new Date().toISOString() }));
      const locked = [await gateLooker(c.deps)(), c.gates.length];
      // a held pull request stays a draft, and is not asked again at every look
      const h = world(join(root, 'held'), 'other file'); await h.ship(); h.holds('land hold'); const hl = gateLooker(h.deps);
      await hl(); h.gatePasses(); await hl(); const asked = h.views.length;
      const held = [h.row()!.state, h.readied.length, await hl(), h.views.length === asked];
      // nothing to do costs no turn
      const quiet = gateDue([{ pr: 1, state: 'running' }, { pr: 2, state: 'red' }, { pr: 3, state: 'handled' }] as never, () => false, new Map(), 0, 240);
      const got = { through, busy, locked, held, quiet };
      const want = { through: ['done', '77', 'handled', '77', 'ok', true], busy: ['busy', 0, 'ok', '77'], locked: ['busy', 0], held: ['pass', 0, 'none', true], quiet: { gates: 0, pass: null } };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : simWorldFailure('FLEET-GATE-IN-A-MINUTE', `${JSON.stringify(got)}\n${JSON.stringify(r)}\n${a.log().slice(-1500)}`);
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
