import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runConductorNode } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from './spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'refused-not-started' | 'accepted' | 'refused-started' | 'refused-no-prior';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE',
  title: 'runConductorNode(place) with deferred launch restores prior attribution on notStarted refusal',
  async run(ctx) {
    const prior = { stage: 'verify', reason: 'tsc-crash', owner: 'worker-a' } as const;
    const now = new Date('2026-12-23T12:00:00Z');
    const modes: readonly Mode[] = ['refused-not-started', 'accepted', 'refused-started', 'refused-no-prior'];

    const observations: Record<string, unknown> = {};
    for (const mode of modes) {
      let calls = 0;
      const c = rig(join(ctx.universeRoot, `open-findings-${ctx.seed}-${mode}`), 'RETRY', () => false, {
        hosts: () => ['worker-a'],
        githubLogin: () => true,
        missionAvailable: () => ({ door: 'native', why: 'fixture native mission' }),
        launchMission: () => {
          calls++;
          if (mode === 'accepted') return { ok: true, id: 'mission-1' };
          if (mode === 'refused-started') return { ok: false, detail: 'started then failed' };
          return { ok: false, notStarted: true, detail: 'launch refused' };
        },
        readMission: () => ({ status: 'running', id: 'mission-1' }),
        launch: () => { throw new Error('unexpected capsule launch'); },
      });
      const d = c.d(now);
      const ledgerPath = join(c.dir, 'ledger.json');
      if (mode !== 'refused-no-prior') {
        const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
        Object.assign(ledger.goals.RETRY, prior);
        writeFileSync(ledgerPath, JSON.stringify(ledger));
      }
      writeFileSync(join(c.dir, 'execution.json'), JSON.stringify({ run: d.runId, paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));

      // Drive the real deferred-launch graph entry point (deferLaunch defaults to true).
      const out = await runConductorNode('place', d);
      const goal = readLedger(d).goals.RETRY!;
      observations[mode] = {
        calls,
        outcome: out.outcome,
        status: goal.status,
        batch: goal.batch ?? null,
        host: goal.host ?? null,
        stage: goal.stage ?? null,
        reason: goal.reason ?? null,
        owner: goal.owner ?? null,
      };

      assert.equal(calls, 1, `${mode}: launchMission called once`);
      if (mode === 'refused-not-started') {
        assert.equal(out.outcome, 'refused', `${mode}: outcome`);
        assert.equal(goal.status, 'verified', `${mode}: status`);
        assert.equal(goal.batch, undefined, `${mode}: batch cleared`);
        assert.equal(goal.host, undefined, `${mode}: host cleared`);
        assert.deepEqual({ stage: goal.stage, reason: goal.reason, owner: goal.owner }, prior, `${mode}: attribution restored`);
      } else if (mode === 'accepted') {
        assert.equal(out.outcome, 'placed', `${mode}: outcome`);
        assert.equal(goal.status, 'placed', `${mode}: status`);
        assert.equal(goal.host, 'worker-a', `${mode}: host`);
        assert.deepEqual({ stage: goal.stage, reason: goal.reason, owner: goal.owner }, { stage: undefined, reason: undefined, owner: undefined }, `${mode}: attribution cleared`);
      } else if (mode === 'refused-started') {
        assert.equal(out.outcome, 'refused', `${mode}: outcome`);
        assert.ok(String((out as { why?: string }).why ?? '').includes('started then failed'), `${mode}: refusal reason`);
        assert.equal(goal.status, 'verified', `${mode}: status`);
        assert.deepEqual({ stage: goal.stage, reason: goal.reason, owner: goal.owner }, { stage: undefined, reason: undefined, owner: undefined }, `${mode}: attribution not restored without notStarted`);
      } else {
        assert.equal(out.outcome, 'refused', `${mode}: outcome`);
        assert.ok(String((out as { why?: string }).why ?? '').includes('launch refused'), `${mode}: refusal reason`);
        assert.equal(goal.status, 'verified', `${mode}: status`);
        assert.deepEqual({ stage: goal.stage, reason: goal.reason, owner: goal.owner }, { stage: undefined, reason: undefined, owner: undefined }, `${mode}: no prior attribution stays absent`);
      }
    }

    ctx.recorder.event('open-findings-55268', observations);
    return { ok: true };
  },
}];
