import assert from 'node:assert/strict';
import { join } from 'node:path';
import { loadHqRelayMissionPolicy, RELAY_EMPTY_ANSWER_NUDGE, RELAY_EMPTY_END_NUDGE, RELAY_NO_COMMIT_NUDGE } from '../../../agent-mission/hq-relay-mission.js';
import { classifyEnvelope, refusedShipment } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { runMission } from '../fleet/fleet-relay-mission-yield.js';
import type { SimWorldScenario } from '../types.js';

// RELAY-MISSION-NO-COMMIT-NUDGE ⊕ RELAY-SHIP-STAGE-FAIL (12-21 01:5x~02:5x: relay missions ended on a prose turn → «nothing to ship»,
// and five shipments failed at HQ's fetch from the wrong spot repository with no reason anywhere).
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RELAY-MISSION-NO-COMMIT-NUDGE-PROOF',
  title: 'A relay mission needs a commit or an explicit blocker, and its shipment names its repository and retries with a reason',
  async run(ctx) {
    const { nudges, shipAttempts, shipRetryMs } = loadHqRelayMissionPolicy();
    const conductor = loadFleetConductorPolicy();
    for (const mode of ['recover', 'blocked', 'stuck', 'prose', 'dirty', 'empty-end'] as const) {
      ctx.recorder.step(mode);
      const result = await runMission(join(ctx.universeRoot, mode), mode);
      const { facts, prompts, shipments, status, receipt, error, shipRepos, gitDir } = result;
      const count = mode === 'recover' || mode === 'prose' || mode === 'empty-end' ? 1 : mode === 'stuck' ? nudges : 0;
      const reason = mode === 'blocked' ? 'blocked' : mode === 'stuck' ? `no-commit-after-${nudges}-nudges` : 'shipped';
      const turns = { recover: 4, blocked: 1, stuck: 2 + nudges, prose: 5, dirty: 2, 'empty-end': 3 }[mode];
      try {
        assert.deepEqual(prompts, Array(count).fill(mode === 'empty-end' ? RELAY_EMPTY_END_NUDGE : RELAY_NO_COMMIT_NUDGE));
        assert.equal(facts.length, 1);
        assert.deepEqual(facts[0], { missionId: result.missionId, turns, nudges: count, reason });
        assert.equal(status, mode === 'stuck' ? 'failed' : 'completed');
        assert.deepEqual(shipments, mode === 'blocked' || mode === 'stuck' ? [] : [{ content: 'Hello', exactHead: true }]);
        if (shipments.length) assert.deepEqual(shipRepos, [gitDir]);
        if (mode === 'blocked') assert.equal(receipt, 'RESULT: CELL blocked=decision: «The owner decides its words.»');
        if (mode === 'stuck') {
          assert.ok(error?.endsWith(`${reason}\n[last-answer] Here is the change.`));
          assert.equal(classifyEnvelope(error!, conductor).cls, 'relay-nothing-to-ship');
        }
      } catch (failure) {
        return { ok: false, diff: `${mode}: ${String(failure)}` };
      }
      ctx.recorder.event('relay.mission', { mode, turns, nudges: count, reason });
    }
    ctx.recorder.step('empty-answer');
    const answered = await runMission(join(ctx.universeRoot, 'empty-answer'), 'empty-answer', 'The answer.');
    try {
      assert.deepEqual(answered.prompts, [RELAY_EMPTY_ANSWER_NUDGE]);
      assert.doesNotMatch(answered.prompts[0]!, /, commit/); // the mission was told that nothing is committed
      assert.deepEqual([answered.status, answered.receipt, answered.shipments.length], ['completed', 'The answer.', 0]);
    } catch (failure) {
      return { ok: false, diff: `empty-answer: ${String(failure)}` };
    }
    for (const mode of ['ship-retry', 'ship-refused', 'ship-wait'] as const) {
      ctx.recorder.step(mode);
      const r = await runMission(join(ctx.universeRoot, mode), mode);
      try {
        if (mode === 'ship-retry') {
          assert.equal(r.status, 'completed');
          assert.deepEqual(r.shipments, [{ content: 'Hello', exactHead: true }]);
          assert.deepEqual(r.waits, [shipRetryMs]);
          assert.deepEqual(r.shipRows.map(row => [row.attempt, row.outcome, row.retry ?? null]), [[1, 'refused', true], [2, 'shipped', null]]);
          assert.match(String(r.shipRows[0]?.detail), /^fetch: /);
        } else if (mode === 'ship-refused') {
          assert.equal(r.status, 'failed');
          assert.equal(r.shipRepos.length, 1);
          assert.deepEqual(r.waits, []);
          assert.equal(r.pending, null);
          assert.match(String(r.error), /HQ shipment refused for mission .* after \d+ attempt\(s\); branch capsule\/\S+ kept on sim-spot in \S+: shipment-worker-failed \(fetch: /);
          // the conductor reads branch and checkout from these very words, and ships the branch itself
          assert.deepEqual(refusedShipment(String(r.error), conductor), { branch: /branch (\S+)/.exec(String(r.error))![1], repo: r.gitDir });
          const c = classifyEnvelope(String(r.error), conductor);
          assert.deepEqual([c.cls, c.action], ['hq-shipment-refused', 'retry']);
        } else {
          assert.equal(r.status, 'running');
          assert.equal(r.error, undefined);
          assert.deepEqual(r.shipments, []);
          assert.equal(r.shipRepos.length, shipAttempts);
          assert.ok(r.shipRepos.every(repo => repo === r.gitDir));
          assert.deepEqual(r.waits, Array.from({ length: shipAttempts - 1 }, (_, i) => shipRetryMs * (i + 1)));
          assert.equal(r.pending?.state, 'waiting');
          assert.equal(r.pending?.attempts, shipAttempts);
          assert.equal(r.pending?.repo, r.gitDir);
          assert.match(String(r.pending?.lastError), /shipment-worker-failed.*fetch:/);
          assert.deepEqual(r.shipRows.map(row => row.outcome), ['refused', 'refused', 'waiting']);
        }
      } catch (failure) {
        return { ok: false, diff: `${mode}: ${String(failure)}` };
      }
      ctx.recorder.event('relay.mission.ship', { mode, attempts: r.shipRepos.length, status: r.status });
    }
    return { ok: true };
  },
}];
