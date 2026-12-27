// WALK-REPAIR-STARTS-LIGHT — 12-25 20:30: the repairs that goal walks had asked for stood in the fleet's line with «nothing on the board says what
// was refused», and only a server with a login may take such a one. The walk had said why; it waits up to 90 minutes for a new head and gives up.
// Real: the door the walk uses, the conductor's nodes from read to place, git. Synthetic: the pull request, the review's words, the ssh hop.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { landRepairAsk, landRepairUnitGoal } from '../../../kit/elan-organ/form-source.js';
import { askedFor } from '../../../kit/fleet-conductor/external-goal.js';
import { liveRepairConductorFleet } from '../../../kit/elan-implement/live.js';
import { readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const BRANCH = 'fleet/part-42', ID = 'LAND-REPAIR-42', WHY = `review fail on this head. ${'It blocks until a new diff clears it. '.repeat(300)}open core 1: the empty list`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WALK-REPAIR-STARTS-LIGHT',
  title: 'The repair a goal walk asks for goes to a light body at once, with the whole refusal and what the review found',
  async run({ universeRoot }) {
    const before = getTestStateRoot(); setTestStateRoot(join(universeRoot, 'test-state'));
    try {
      const w = await world(join(universeRoot, 'walk'), { 42: { branch: BRANCH } }, []), ask = async (head: string) => {
        const r = await liveRepairConductorFleet(w.state).spawn({ target: 'child-harness', owner: 'goal-to-main', goal: landRepairAsk(42, head, 'review-fail', WHY), params: { elan: 'goal-to-main' } });
        assert.equal(r.ok, true, JSON.stringify(r));
      };
      Object.assign(w.d().ports, { reviewFindings: () => ['src/part.py: the empty list is not handled'] });
      const row = () => readLedger(w.d()).goals[ID]!, prepare = async () => { for (const node of ['read', 'route', 'write', 'verify'] as const) await runConductorNode(node, w.d()); };
      // The pull request moves while the goal waits: the goal is asked for again at the new head and keeps the reason.
      await ask(w.tip(BRANCH)); w.push(BRANCH, 'src/part.py', 'the body went on\n'); await ask(w.tip(BRANCH)); await prepare();
      const [x] = w.placed(), text = x?.goals[0]?.goal ?? '';
      assert.deepEqual([x?.kind, row().status, row().notLight, x?.env.ELANOUS_REPAIR_HEAD === w.tip(BRANCH)], ['subagent', 'placed', undefined, true], JSON.stringify(row()).slice(0, 900) + w.log().slice(-900));
      assert.deepEqual([text.includes('open core 1: the empty list'), text.includes('src/part.py: the empty list is not handled')], [true, true], text.slice(0, 2500));
      assert.equal(askedFor('PR #42 needs a look'), undefined);
      // A goal that an older build wrote has the reason in its task line only. One that says nothing stays with the heavier body.
      const old = await world(join(universeRoot, 'old'), { 42: { branch: BRANCH }, 43: { branch: 'fleet/part-43' } });
      Object.assign(old.d().ports, { repairWhy: () => null });
      const path = join(old.d().dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as { goals: Record<string, { goal: string }> };
      l.goals[ID]!.goal = l.goals[ID]!.goal.replace(/^Task: .*$/mu, `Task: ${landRepairUnitGoal(42, old.tip(BRANCH), 'conflict', 'main went on')}`); writeFileSync(path, JSON.stringify(l));
      old.placed(); old.placed();   // one server, so the second is looked at in the next round
      assert.deepEqual(old.launches.flatMap(y => y.goals.map(g => [g.id, y.kind === 'subagent'])), [[ID, true], ['LAND-REPAIR-43', false]], old.log().slice(-1200));
      return { ok: true };
    } finally { setTestStateRoot(before ?? null); }
  },
}];
