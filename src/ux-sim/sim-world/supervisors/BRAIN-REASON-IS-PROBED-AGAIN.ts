// One part of BRAIN-REASON-HEALS-ITSELF: a server whose AI brain is signed out is refused by name, and the guardian's next look brings it back
// without a person. The other parts of that promise (safe repairs, one named alert for each reason) have no scene; its own scene stays red.
// Only the servers' answers are made up: the guardian's node, the door, its policy and its ledger are the shipped ones.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { BrainDoor, type DoorIo } from '../../../kit/brain-door/live.js';
import { capsuleReady } from '../../../kit/brain-door/capsule-ready.js';
import { runBrainSupplyNode, type SupplyPorts } from '../../../kit/brain-door/supply-node.js';
import { recordBrainObservation } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const ROUTE = 'claude-acp';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRAIN-REASON-IS-PROBED-AGAIN',
  title: 'A signed-out brain is refused by name and comes back at the next look after its sign-in',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'resource-ledger.jsonl');
    let now = Date.parse('2026-12-22T05:00:00Z');
    const io: DoorIo = {
      ledgerPath, now: () => now, gradeSteps: () => [], roleSteps: () => [ROUTE],
      append: fact => { recordBrainObservation(fact, ledgerPath); },
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }),
    };
    const door = new BrainDoor(io);
    const signedIn: Record<string, boolean> = { 'worker-a': false, 'worker-b': true };
    const ports: SupplyPorts = {
      door, host: 'hq', hosts: () => ['worker-a', 'worker-b', 'worker-c'], probeLocal: async () => [],
      probeRemote: host => host === 'worker-c' ? { error: 'timeout' }
        : { rows: [{ provider: 'claude', signedIn: signedIn[host]!, ping: signedIn[host] ? 'ok' : 'skipped', detail: null }] },
    };
    const look = async () => { now += 60_000; return runBrainSupplyNode('probe-hosts', {}, ports); };
    const ask = (host: string) => { const c = door.ask({ role: 'review', host, quiet: true }); return c.ok ? c.id : c.refused; };

    const first = await look();
    const refused = ask('worker-a');
    ctx.recorder.event('brain.first-look', { outcome: first.outcome, a: refused, b: ask('worker-b') });
    assert.notEqual(refused, ROUTE, 'a signed-out server must not be asked to think');
    assert.match(refused, /claude/u, `the refusal must name the brain: ${refused}`);
    assert.match(refused, /sign/iu, `the refusal must say what is wrong: ${refused}`);
    assert.equal(ask('worker-b'), ROUTE, 'one signed-out server must not hold the brain on another one');
    assert.equal(first.outcome, 'partial', 'a server that did not answer must be told');
    assert.equal((first.result as { hosts: Record<string, { error?: string }> }).hosts['worker-c']?.error, 'timeout');

    signedIn['worker-a'] = true;
    await look();
    ctx.recorder.event('brain.second-look', { a: ask('worker-a') });
    assert.equal(ask('worker-a'), ROUTE, 'after the sign-in the next look must bring the brain back');

    // Another process reads the same ledger: what was learned is not lost with this one.
    assert.equal(new BrainDoor(io).ask({ role: 'review', host: 'worker-a', quiet: true }).ok, true);
    // The worker's own answer decides whether a body may start there, and the reason names server and brain.
    const start = (answer: string | null) => capsuleReady({ host: 'worker-a', route: ROUTE, path: 'true' }, () => answer);
    assert.equal(start('{"ready":true}'), null);
    assert.equal(start('{"ready":false}'), `the worker on worker-a has no live login for ${ROUTE}`);
    assert.equal(start(null), undefined, 'no answer is not «no login»');
    return { ok: true };
  },
}];
