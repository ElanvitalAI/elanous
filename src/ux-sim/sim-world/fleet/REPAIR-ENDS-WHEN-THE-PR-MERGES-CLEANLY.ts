// A real conflicting git history and the shipped conductor: an ended repair is not an end to the conflict.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { world } from './repair-goals-go-to-subagents.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'REPAIR-ENDS-WHEN-THE-PR-MERGES-CLEANLY';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'A repair ends only when the present pull request merges cleanly',
  async run(ctx) {
    for (const ended of ['card', 'done'] as const) {
      const w = await world(join(ctx.universeRoot, ended), {
        7: { branch: 'fleet/seven', file: 'src/shared.py', main: 'main conflicts\n' },
      });
      const path = join(w.state, 'loop-agents/fleet-conductor/ledger.json');
      // A previously successful repair can be followed by a new conflict as main advances.
      if (ended === 'done') {
        const firstMain = w.tip('main');
        const before = JSON.parse(readFileSync(path, 'utf8'));
        before.goals['LAND-REPAIR-7'].status = 'done';
        before.goals['LAND-REPAIR-7'].why = `clean at main ${firstMain}`;
        writeFileSync(path, JSON.stringify(before));
        w.push('main', 'src/shared.py', 'main moved again\n');
      } else {
        const ledger = JSON.parse(readFileSync(path, 'utf8'));
        ledger.goals['LAND-REPAIR-7'].status = ended;
        writeFileSync(path, JSON.stringify(ledger));
      }
      // The land scan records a conflict at this exact PR head and main.
      const head = w.tip('fleet/seven'), main = w.tip('main');
      mkdirSync(join(w.state, 'flow-council'), { recursive: true });
      writeFileSync(join(w.state, 'flow-council/conflicts.json'), JSON.stringify({ at: new Date().toISOString(), main,
        closeCandidates: [], unmeasured: [], conflicts: [{ pr: 7, head, main, evidence: `main ${main} conflicts with head ${head}: src/shared.py` }] }));
      for (const node of ['read', 'route', 'write', 'verify', 'place'] as const) await runConductorNode(node, w.d());
      const sent = w.launches.flatMap(x => x.goals).filter(g => g.id === 'LAND-REPAIR-7');
      assert.equal(sent.length, 1, `${ended}: exactly one repair should be placed`);
      assert.match(sent[0]!.goal, /src\/shared\.py/, `${ended}: name the conflicting file`);
      await runConductorNode('place', w.d());
      assert.equal(w.launches.flatMap(x => x.goals).filter(g => g.id === 'LAND-REPAIR-7').length, 1, 'an in-flight repair is not duplicated');
      // The second attempt failed on the same head and clash: it must stay a single case.
      const after = JSON.parse(readFileSync(path, 'utf8'));
      after.goals['LAND-REPAIR-7'].status = 'card';
      writeFileSync(path, JSON.stringify(after));
      for (const node of ['read', 'route', 'write', 'verify', 'place'] as const) await runConductorNode(node, w.d());
      assert.equal(w.launches.flatMap(x => x.goals).filter(g => g.id === 'LAND-REPAIR-7').length, 1, 'the same case is not sent a second time');
      // The scan could not be read: no repair is reopened and the reason is recorded.
      writeFileSync(join(w.state, 'flow-council/conflicts-error.json'), '{}');
      await runConductorNode('read', w.d());
      assert.equal(w.row().status, 'card');
      assert.match(w.log(), /conflict-repair-unread/);
    }
    // The policy gives this line one place: another conflict waits without becoming done.
    const limited = await world(join(ctx.universeRoot, 'limited'), {
      21: { branch: 'fleet/a', file: 'src/shared.py', main: 'conflict\n' },
      22: { branch: 'fleet/b', file: 'src/shared.py' },
    });
    const limitPath = join(limited.state, 'loop-agents/fleet-conductor/ledger.json');
    const limitLedger = JSON.parse(readFileSync(limitPath, 'utf8'));
    for (const id of ['LAND-REPAIR-21', 'LAND-REPAIR-22']) limitLedger.goals[id].status = 'done';
    writeFileSync(limitPath, JSON.stringify(limitLedger));
    const limitMain = limited.tip('main');
    mkdirSync(join(limited.state, 'flow-council'), { recursive: true });
    writeFileSync(join(limited.state, 'flow-council/conflicts.json'), JSON.stringify({ at: new Date().toISOString(), main: limitMain, closeCandidates: [], unmeasured: [],
      conflicts: [21, 22].map(pr => { const head = limited.tip(pr === 21 ? 'fleet/a' : 'fleet/b'); return { pr, head, main: limitMain, evidence: `main ${limitMain} conflicts with head ${head}: src/shared.py` }; }) }));
    const set = await setOpsValue({ key: 'pr-aging.yaml#triage.conflict_repair_waiting_max', value: 1, by: 'OP', why: 'Simulation capacity' }, { stateRoot: limited.state });
    assert.equal(set.ok, true);
    await runConductorNode('read', limited.d());
    assert.equal(limited.row('LAND-REPAIR-21').status, 'routed');
    assert.equal(limited.row('LAND-REPAIR-22').status, 'card');
    assert.match(limited.row('LAND-REPAIR-22').why, /capacity/);

    // A green check is not completion if this head still conflicts; a clean recheck is.
    const check = await world(join(ctx.universeRoot, 'check'), { 11: { branch: 'fleet/check', file: 'src/shared.py', main: 'conflict\n' } });
    const checkPath = join(check.state, 'loop-agents/fleet-conductor/ledger.json');
    const checks = JSON.parse(readFileSync(checkPath, 'utf8')), checkHead = check.tip('fleet/check');
    checks.goals['LAND-REPAIR-11'].status = 'autopsy';
    checks.goals['LAND-REPAIR-11'].repairCheck = { pr: 11, head: checkHead };
    checks.pregates['11'] = { pr: 11, head: checkHead, state: 'pass', tried: [], requeues: 0, at: new Date().toISOString(), cell: null, world: null, version: 'sim' };
    writeFileSync(checkPath, JSON.stringify(checks));
    const d = check.d(), facts = d.ports.repairFacts!;
    let inside = false;
    d.ports.repairFacts = target => { inside ||= !!turnHolder(d); return facts(target); };
    await runConductorNode('pregate', d);
    assert.equal(check.row().status, 'card');
    assert.match(check.row().why, /conflicts/);
    assert.equal(inside, false, 'merge measurement precedes the conductor turn');
    check.push('fleet/check', 'src/shared.py', 'main moved the same way\n');
    check.push('main', 'src/shared.py', 'main moved the same way\n');
    const cleanHead = check.tip('fleet/check'), now = JSON.parse(readFileSync(checkPath, 'utf8'));
    now.goals['LAND-REPAIR-11'].status = 'autopsy';
    now.goals['LAND-REPAIR-11'].repairCheck = { pr: 11, head: cleanHead };
    now.pregates['11'].head = cleanHead;
    writeFileSync(checkPath, JSON.stringify(now));
    await runConductorNode('pregate', d);
    assert.equal(check.row().status, 'done');

    // An unreadable scan cannot reopen even an otherwise eligible, never-retried ended repair.
    const unread = await world(join(ctx.universeRoot, 'unread'), { 9: { branch: 'fleet/nine', file: 'src/shared.py', main: 'conflict\n' } });
    const path = join(unread.state, 'loop-agents/fleet-conductor/ledger.json');
    const ledger = JSON.parse(readFileSync(path, 'utf8'));
    ledger.goals['LAND-REPAIR-9'].status = 'done';
    writeFileSync(path, JSON.stringify(ledger));
    await runConductorNode('read', unread.d());
    assert.equal(unread.row().status, 'done');
    assert.match(unread.log(), /conflict-repair-unread/);
    return { ok: true };
  },
}];
