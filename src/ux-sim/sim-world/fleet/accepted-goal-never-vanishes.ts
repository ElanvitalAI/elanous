// ACCEPTED-GOAL-NEVER-VANISHES — the scene uses the real fleet intake, ledger save and retry door.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLaunchRequestDoor } from '../../../execution-loop/launch-gate.js';
import { conductorOverflowFleet, withConductorLock } from '../../../kit/fleet-conductor/external-goal.js';
import assert from 'node:assert/strict';
import { endTurn, tryTurn } from '../../../kit/fleet-conductor/turn.js';
import { loadFleetConductorPolicy, readLedger, saveLedger, takeQueuedGoals, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { queuedGoalWrites, takeGoalQueue } from '../../../kit/fleet-conductor/goal-queue.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACCEPTED-GOAL-NEVER-VANISHES',
  title: 'Accepted fleet goals remain durable and recoverable',
  async run(ctx) {
    ctx.readProduct('src/kit/fleet-conductor/ledger-file.ts');
    ctx.readProduct('src/execution-loop/launch-gate.ts');
    ctx.readProduct('src/harness/harness-cli-command.ts');
    const root = join(ctx.universeRoot, 'accepted-goal');
    const ledger = join(root, 'ledger.json');
    mkdirSync(root, { recursive: true });
    const now = '2026-12-26T00:14:39.000Z';
    const accepted = ['run-be70c300', 'run-91a19ebd', 'run-a2dda8c8', 'run-92eec6e7-252f-4250-9bd1-122ce426f41c'];
    const rows = Object.fromEntries(accepted.map((askRunId, i) => [askRunId, { id: `ASK-${i}`, askRunId, status: 'verified', at: now }]));
    writeFileSync(ledger, JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
    const staleSnapshot = { 'ship-round': { id: 'ship-round', status: 'verified', at: now } };
    const acceptedSave = withConductorLock(root, 'asker', new Date(now), 30, l => {
      for (const id of accepted) delete l.goals[id];
      Object.assign(l.goals, staleSnapshot);
      return true;
    });
    if (!acceptedSave.ok) return simWorldFailure('the accepted intake could not save its ledger row');
    const afterStaleSave = JSON.parse(readFileSync(ledger, 'utf8')) as { goals: Record<string, unknown> };
    if (accepted.some(id => !afterStaleSave.goals[id])) return simWorldFailure('accepted run id vanished from a stale ledger save');

    const contractText = '## CONTRACT\\n```yaml\\ncontract: goal-contract@1\\ncore: [broken\\n```';
    const contractRead = contractFromDocument(contractText);
    if (!('error' in contractRead)) return simWorldFailure('unreadable contract was accepted at intake');
    const door = openLaunchRequestDoor({ root: ctx.universeRoot, source: 'accepted-goal-sim', readFleetRows: () => [] });
    const request = door.requestId('an accepted request with a missing fleet row');
    if (door.consume(request).status !== 'consumed') return simWorldFailure('the fleet door did not accept the request');
    if (!door.claim) return simWorldFailure('fleet door has no retry claim path');
    const retry = door.claim(request);
    if (retry.status !== 'claimed') return simWorldFailure(`missing-row retry was refused: ${retry.status}`);
    retry.release();
    const reopened = door.rows(request).find(row => row.event === 'reopened-no-start');
    if (!reopened || !String(reopened.reason).includes('no fleet rows')) return simWorldFailure('missing-row retry had no explicit one-line reason');
    const secondRetry = openLaunchRequestDoor({ root: ctx.universeRoot, source: 'accepted-goal-sim', readFleetRows: () => [] }).claim!(request);
    try {
      assert.equal(secondRetry.status, 'refused', 'a missing-row receipt can reopen only once across door instances');
      assert.equal(door.rows(request).filter(row => row.event === 'reopened-no-start').length, 1);
      assert.equal(reopened.reason, 'no fleet rows for request; retrying the accepted request');
    } finally {
      if (secondRetry.status === 'claimed' || secondRetry.status === 'forced') secondRetry.release();
    }
    ctx.recorder.event('accepted-goal-ledger', { accepted: accepted.length, durableRows: accepted.length, retry: 'reopened-no-start' });
    const dir = join(ctx.universeRoot, 'conductor');
    const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'ask' });
    const events: string[] = [];
    const result = await submitAskFleet({ fleet, runId: 'run-bad', goal: 'Goal\n\n## CONTRACT\n```yaml\n[\n```', host: 'worker', why: 'test', append: entry => events.push(entry.event) });
    assert.equal(result.ok, false, 'unreadable contract must not be accepted');
    if (result.ok) throw new Error('unreadable contract accepted');
    assert.equal(result.refused, 'Invalid goal contract: Invalid contract YAML');
    assert.deepEqual(events, ['fleet-refused']);
    assert.deepEqual(readLedger({ dir }).goals, {});
    ctx.recorder.event('fleet.contract-refused', { reason: result.refused });

    // If a lifetime check throws, both locks must still be released for the next round.
    const cut = new Error('synthetic lifetime check interruption');
    assert.throws(() => withConductorLock(dir, 'interrupted-asker', new Date(), 30, () => {
      const rival = { dir, runId: 'interrupted-ship' };
      const gotTurn = tryTurn(rival);
      try { assert.equal(gotTurn, false, 'accepted-goal lifetime check excludes a concurrent ship writer'); }
      finally { if (gotTurn) endTurn(rival); }
      throw cut;
    }), error => error === cut);
    const recovered = withConductorLock(dir, 'recovered-asker', new Date(), 30, () => true);
    assert.deepEqual(recovered, { ok: true, value: true }, 'a throwing lifetime check releases both locks');

    // A second ship/refill writer must not obtain its turn during an external ledger write.
    const writer = withConductorLock(dir, 'ask-writer', new Date(), 30, () => {
      const contender = { dir, runId: 'ship' };
      const got = tryTurn(contender);
      if (got) endTurn(contender);
      return got;
    });
    assert.deepEqual(writer, { ok: true, value: false }, 'external writer owns the same turn as ship and refill');

    const deps = { dir, runId: 'refill', now: new Date('2026-12-26T00:00:00Z'), policy: loadFleetConductorPolicy(), ports: {} } as ConductorDeps;
    const ship = { dir, runId: 'ship' };
    assert.equal(tryTurn(ship), true);
    try {
    const stale = readLedger(deps);
    const acceptedWhileHeld: string[] = [];
    const stillPresent = (id: string): boolean => Object.values(readLedger(deps).goals).some(g => g.askRunId === id)
      || queuedGoalWrites(dir).some(w => w.op === 'launch' && w.row.askRunId === id);
    for (const id of ['run-one', 'run-two', 'run-three', 'run-four']) {
      const submitted = await submitAskFleet({ fleet, runId: id, goal: `Goal ${id}`, host: 'worker', why: 'test', append: () => {} });
      assert.equal(submitted.ok, true);
      acceptedWhileHeld.push(id);
      for (const acceptedId of acceptedWhileHeld) assert.equal(stillPresent(acceptedId), true, `${acceptedId} remains present after intake`);
      assert.equal(queuedGoalWrites(dir).some(w => w.op === 'launch' && w.row.askRunId === id), true, `${id} waits while ship has a snapshot`);
    }
    saveLedger(deps, stale);
    for (const acceptedId of acceptedWhileHeld) assert.equal(stillPresent(acceptedId), true, `${acceptedId} survives stale save`);
    } finally { endTurn(ship); }
    // Cut after reading the line but before its ledger save: the original entries still exist.
    const interrupted = readLedger(deps);
    const pending = takeGoalQueue(dir, interrupted.goals as never, 20);
    assert.equal(pending.taken.length, 4);
    assert.equal(queuedGoalWrites(dir).length, 4);
    assert.deepEqual(Object.keys(readLedger(deps).goals), []);
    const taken = takeQueuedGoals(deps, readLedger(deps));
    assert.equal(taken.taken.length, 4);
    assert.deepEqual(Object.values(readLedger(deps).goals).map(g => g.askRunId).sort(), ['run-four', 'run-one', 'run-three', 'run-two']);
    assert.equal(queuedGoalWrites(dir).length, 0);

    // Stopping while the conductor holds its turn removes the accepted queued goal.
    const queueHolder = { dir, runId: 'stop-queue-holder' };
    assert.equal(tryTurn(queueHolder), true);
    try {
      const queuedStop = await submitAskFleet({ fleet, runId: 'run-stop-queued', goal: 'Goal to stop while queued', host: 'worker', why: 'test', append: () => {} });
      assert.equal(queuedStop.ok, true);
      if (!queuedStop.ok) throw new Error('queued stop goal was not accepted');
      assert.equal(queuedGoalWrites(dir).some(w => w.op === 'launch' && w.row.askRunId === 'run-stop-queued'), true);
      const stopResult = await fleet.stop(queuedStop.workerId, 'synthetic requester stop');
      assert.deepEqual(stopResult, { ok: true, detail: 'stopped (removed from goal queue)' });
      assert.equal(queuedGoalWrites(dir).some(w => w.op === 'launch' && w.row.askRunId === 'run-stop-queued'), false);
    } finally { endTurn(queueHolder); }

    // The asker's own stop must terminate a goal that the intake accepted.
    const toStop = await submitAskFleet({ fleet, runId: 'run-stop', goal: 'Goal to stop', host: 'worker', why: 'test', append: () => {} });
    assert.equal(toStop.ok, true);
    if (!toStop.ok) throw new Error('stop goal was not accepted');
    assert.equal(Object.values(readLedger(deps).goals).some(g => g.askRunId === 'run-stop'), true);
    const stopped = await fleet.stop(toStop.workerId, 'synthetic requester stop');
    assert.equal(stopped.ok, true);
    const stopRow = Object.values(readLedger(deps).goals).find(g => g.askRunId === 'run-stop');
    assert.equal(stopRow?.status, 'failed');
    const collected = await fleet.collect(toStop.workerId);
    assert.equal('final' in collected && collected.final, true);

    // A failed read must not replace the existing ledger with an empty one.
    const broken = join(ctx.universeRoot, 'broken'); mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, 'ledger.json'), '{');
    assert.throws(() => withConductorLock(broken, 'broken', new Date(), 30, () => 1), /Unreadable conductor ledger/);
    return { ok: true };
  },
}];
