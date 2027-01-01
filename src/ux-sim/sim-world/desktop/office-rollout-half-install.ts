import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { rolloutSummary } from '../../../../scripts/office-rollout.js';
import { runOfficeRollout, type RolloutPorts } from '../../../platform/office-rollout.js';
import { rolloutFixture } from '../supervisors/GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'OFFICE-ROLLOUT-EDGE-HALF-INSTALL',
  title: 'An interrupted installation is retried',
  async run({ recorder }) {
    const { root, dir, targets, plan, artifact } = rolloutFixture(2);
    let state: 'clean' | 'partial' | 'installed' = 'clean';
    let inFlight: unknown;
    const calls: string[] = [];
    const ports: RolloutPorts = {
      artifact,
      install: async target => {
        calls.push(target.id);
        if (target.id === targets[0]!.id) {
          if (state === 'clean') {
            state = 'partial';
            inFlight = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')).rows[0];
            return { status: 'failed', reason: 'install-failed' };
          }
          assert.equal(state, 'partial');
          state = 'installed';
        }
        return { status: 'installed', reason: 'installed' };
      },
      screen: async target => ({ opened: target.id !== targets[0]!.id || state === 'installed', version: plan.version }),
    };
    try {
      const first = await runOfficeRollout({ root, ports });
      assert.deepEqual(inFlight, { id: targets[0]!.id, status: 'needs-human', reason: 'remote-outcome-unknown', version: null });
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), first);
      assert.deepEqual(first.rows[0], { id: targets[0]!.id, status: 'failed', reason: 'install-failed', version: null });
      assert.equal(first.rows[1]!.status, 'verified');
      assert.equal(state, 'partial');
      const summary = rolloutSummary(first);
      assert.equal(summary.verified, 1);
      assert.ok(JSON.stringify(summary.card).includes('install-failed'));
      calls.length = 0;
      const retry = await runOfficeRollout({ root, ports, retry: true });
      assert.deepEqual(calls, [targets[0]!.id]);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), retry);
      assert.equal(state, 'installed');
      assert.equal(retry.rows[0]!.status, 'verified');
      assert.equal(rolloutSummary(retry).verified, 2);
      recorder.event('office.rollout.half-install', { initial: first.rows[0]!.reason, final: retry.rows[0]!.status });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'half-install rollout mismatch', diff: String(error) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
