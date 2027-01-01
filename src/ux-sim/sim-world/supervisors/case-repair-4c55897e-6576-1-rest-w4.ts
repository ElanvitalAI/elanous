// CASE-REPAIR-4C55897E-6576-1-REST-W4 — real supervisors, fake rerun.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { inboxSnapshot } from '../../../kit/failure-inbox/snapshot.js';
import { recordIntake, readIntake } from '../../../kit/cos-capacity/live.js';
import { runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import { superviseRun, type SupervisorDecision, type SupervisorJobResult } from '../../../self-dev/run-supervisor.js';
import type { SimWorldScenario } from '../types.js';

const failures = (root: string) => [...inboxSnapshot(root).rows.values()];
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-4C55897E-6576-1-REST-W4',
  title: 'Ownerless intake does not promise ORG-SENSOR readback closure',
  async run(ctx) {
    {
    const root = join(ctx.universeRoot, 'ownerless-intake');
    const at = Date.parse('2026-12-23T00:00:00Z');
    const row = recordIntake(root, {
      id: 'w4-readback-incident', at, source: 'incident', sender: 'DSP',
      kind: 'readback:wake:W4', incident_key: 'readback:wake:W4',
      body: 'readback incident requires an ownerless handoff', actionRequired: true,
    });
    assert.equal(row?.decision, 'direct');
    assert.equal(row?.reason, 'ownerless');
    assert.equal(row?.owner, 'ORG-SENSOR');
    assert.ok(row?.due !== undefined);

    const result = runCapacitySupervisor(root, 'card', row.due + 1);
    const goal = [...inboxSnapshot(root).rows.values()].find(failure => failure.by === 'COS');
    const actual = {
      cards: result.cards,
      line: goal?.line,
      done: goal?.done,
      owner: row.owner,
    };
    ctx.recorder.event('ownerless-intake-goal', actual);

    assert.equal(result.cards, 1);
    assert.ok(goal);
    assert.equal(goal.line.includes('ORG-SENSOR'), false);
    assert.equal(goal.line.includes('close'), false);
    assert.equal(goal.done?.includes('closed by ORG-SENSOR'), false);
    assert.equal(goal.line, 'Ownerless «readback» intake was not handed off in time');
    assert.equal(goal.done, 'The next «readback» has a named owner and deadline before the intake deadline.');
    assert.equal(runCapacitySupervisor(root, 'card', row.due + 1).cards, 0);
    assert.equal(failures(root).filter(failure => failure.by === 'COS').length, 1);

    const namedRoot = join(ctx.universeRoot, 'named-owner-preserved');
    for (const pr of [101, 102]) {
      const namedRow = recordIntake(namedRoot, {
        id: `named-${pr}`, at, source: 'incident', sender: 'LAND-GRAPH',
        kind: `pr-${pr}-held`, incident_key: `pr-${pr}-held`, stage: 'lands_per_hour', body: 'PR is held',
      });
      assert.equal(namedRow?.owner, 'TRAIN-MANAGER');
    }
    const namedResult = runCapacitySupervisor(namedRoot, 'card', at + 24 * 60 * 60_000);
    const namedFailures = failures(namedRoot).filter(failure => failure.by === 'COS');
    assert.equal(namedResult.cards, 2);
    assert.deepEqual(namedFailures.map(failure => [failure.ref, failure.count]), [['owner-sla:TRAIN-MANAGER:pr-held', 2]]);
    assert.equal(namedFailures[0]?.line, 'TRAIN-MANAGER does not close «pr-held» in time');
    assert.equal(namedFailures[0]?.done, 'The next «pr-held» is closed by TRAIN-MANAGER before its deadline.');
    assert.equal(runCapacitySupervisor(namedRoot, 'card', at + 24 * 60 * 60_000).cards, 0);
    }
    {
    const input = {
      id: 'readback-ownerless', sender: 'WATCH', source: 'incident' as const,
      at: Date.parse('2026-12-18T13:15:00Z'), kind: 'unmapped-readback-incident',
      incident_key: 'unmapped-readback-incident:1', body: 'Readback incident has no assigned owner',
    };
    const intake = recordIntake(ctx.universeRoot, input);
    assert.equal(intake?.owner, 'ORG-SENSOR', 'the real intake routes the owner gap to ORG-SENSOR');
    assert.equal(intake?.reason, 'ownerless');
    assert.equal(recordIntake(ctx.universeRoot, input)?.id, 'readback-ownerless', 'retry retains the original record');
    assert.equal(readIntake(ctx.universeRoot).length, 1, 'retry does not add a duplicate intake record');
    const piece = {
      taskId: 'ownerless-intake', feature: 'Repair ownerless intake handling; an incident is routed to ORG-SENSOR.', status: 'failed', stage: 'error',
      targetPaths: ['src/kit/incident/live.ts'], error: { code: 'BOOM', message: 'ownerless intake repair failed' },
    } as SupervisorJobResult;
    const goals: string[] = [];
    const decisions: SupervisorDecision[] = [];
    await superviseRun({
      initial: [piece], repairGoalExecution: true, needsHumanReasonRepairExecution: true,
      runStore: { runId: 'ownerless-intake-scene', operatorDir: join(ctx.universeRoot, 'operator') },
      rerun: async (_previous, invocation) => {
        const goal = invocation.repairGoals?.['ownerless-intake'];
        assert.equal(typeof goal, 'string', 'the real rerun receives a repair goal');
        goals.push(goal!);
        return [piece];
      },
      onDecision: (decision) => decisions.push(decision),
      sweepPendingMerges: async () => ({ pending: 0, merged: 0 }),
      taskAgentShadow: false, taskAgentRejudge: false,
    });
    assert.equal(goals.length, 1, 'one real repair goal is authored');
    assert.match(goals[0]!, /incident is routed to ORG-SENSOR/, 'the intake routing fact is preserved');
    assert.doesNotMatch(goals[0]!, /ORG[ -]SENSOR\s+will\s+close\s+the\s+next\s+readback\s+incident/i, 'the goal must not promise ORG-SENSOR will close the next readback incident');
    assert.match(goals[0]!, /Repair ownerless intake handling/, 'the original repair remains in the goal');
    assert.match(goals[0]!, /supervisor-needs-human-repair:no-piece/, 'the existing reason-specific repair is retained');
    assert.equal(decisions.at(-1)?.stopReason, 'needs-human', 'a repeated failed repair is handed off, not declared done');
    ctx.recorder.event('ownerless-repair', { goals: goals.length, stopReason: decisions.at(-1)?.stopReason });
    }
    return { ok: true };
  },
}];
