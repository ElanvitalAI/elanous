// HELD-PR-REPAIR-FINDS-A-SEAT — a held pull request is repaired on a host that has no GitHub login: HQ pushes the commit and the hold stays.
// Real: the place, harvest and ship nodes, the reading and seeding of the pull request, the subagent with its checkout, the hold file and the
// push of HQ, between four git repositories; the host has no way to push. Synthetic: the model's reply and the list of pull requests.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { fleetPrStep } from '../../../kit/fleet-conductor/foreign-pr.js';
import { fleetPrHeld } from '../../../kit/fleet-conductor/graph-nodes.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { world } from '../fleet/repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HELD-PR-REPAIR-FINDS-A-SEAT',
  title: 'A held pull request is repaired on a host without a login, HQ pushes the commit and the hold stays',
  async run(ctx) {
    const previous = getTestStateRoot(), root = ctx.universeRoot, branch = 'fleet/part-42', own = { 42: { branch } };
    setTestStateRoot(join(root, 'test-state'));
    try {
      const held = async (name: string, hold: string | null, prs: Parameters<typeof world>[1] = own) => {
        const w = await world(join(root, name), prs), file = join(w.state, 'land-graph/holds.json');
        // Each simulated repository is a separate universe: do not let one world's open failure case hold the next world's repair.
        const localState = join(root, name, 'test-state');
        rmSync(localState, { recursive: true, force: true });
        setTestStateRoot(localState);
        rmSync(join(w.state, 'failure-inbox.jsonl'), { force: true });
        mkdirSync(join(w.state, 'land-graph'), { recursive: true });
        if (hold !== null) writeFileSync(file, hold);
        return { ...w, file };
      };
      const by = (reason: string) => JSON.stringify({ 42: { by: 'OP', reason, at: '2026-12-25T00:00:00Z' } }), read = by('DIRECTOR reads this first');

      // C1 the repair starts on the host without a login, and HQ puts its commit on the branch of the pull request.
      const a = await held('held', read), before = a.tip(branch), [first] = a.placed();
      assert.equal(first?.kind, 'subagent', a.log().slice(-1500));
      const made = await a.body(first, 'echo repaired >> src/part.py');
      await a.harvest();
      assert.deepEqual([made.state, a.show(branch, 'src/part.py'), a.grew(before, branch)], ['done', 'change of 42\nrepaired\n', true], a.log().slice(-1500));
      // C2 the hold is the same file, and what makes a pull request ready still refuses it at the new head.
      const why = fleetPrHeld(a.state, 42, { title: 'fleet: a part', labels: [] });
      assert.equal(readFileSync(a.file, 'utf8'), read);
      assert.match(why ?? '', /DIRECTOR reads this first/);
      assert.deepEqual(fleetPrStep({ number: 42, state: 'OPEN', isDraft: true, head: a.tip(branch) }, why), { pr: 42, skip: `held: ${why}` });

      // E1 somebody pushes to the held pull request during the repair: their commit stays, and the repair starts again from it.
      const b = await held('moved', read), [m] = b.placed();
      await b.body(m, 'echo repaired >> src/part.py', () => b.push(branch, 'src/shared.py', 'somebody else\n'));
      const theirs = b.tip(branch);
      await b.harvest();
      assert.deepEqual([b.tip(branch) === theirs, b.row().status], [true, 'verified'], b.log().slice(-1500));
      // The first failure stays in the inbox; placement must recover without deleting it.
      const inbox = join(b.state, 'failure-inbox.jsonl');
      const failure = readFileSync(inbox, 'utf8');
      assert.notEqual(failure, '');
      let again = b.placed()[0];
      for (let tries = 0; !again && tries < 6; tries++) { again = b.placed()[0]; }
      await b.body(again, 'echo repaired >> src/part.py'); await b.harvest();
      assert.deepEqual([again?.kind, b.show(branch, 'src/shared.py'), b.show(branch, 'src/part.py')], ['subagent', 'somebody else\n', 'change of 42\nrepaired\n'], b.log().slice(-1500));
      assert.ok(readFileSync(inbox, 'utf8').includes(failure), 'the first failure record remains');

      // E2 a sign-in file, a hold that names guarded work, one whose work goes on elsewhere, and a hold file nobody can read: no light body.
      const stays: Record<string, [string, Parameters<typeof world>[1]?]> = {
        file: [read, { 42: { branch, file: 'src/auth/session.py' } }], money: [by('money: the owner reads it')], secret: [by('secret work: read before it lands')],
        secretFile: [by('OP reads this before landing'), { 42: { branch, file: 'src/secret/config.py' } }],
        deletion: [by('deletion code: DIRECTOR reads it')], customer: [by('고객 앱 코드')], next: [by('The next round replaces it')], unread: ['{"42": '],
      };
      for (const [name, [hold, prs]] of Object.entries(stays)) {
        const w = await held(name, hold, prs);
        assert.deepEqual([name, w.placed().filter(x => x.kind === 'subagent').length, w.sent()], [name, 0, false], w.log().slice(-1200));
      }
      ctx.recorder.event('held-repair', { made: made.state, why });
      return { ok: true };
    } finally { setTestStateRoot(previous ?? null); }
  },
}];
