import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { rolloutSummary } from '../../../../scripts/office-rollout.js';
import { runOfficeRollout, type RolloutPorts } from '../../../platform/office-rollout.js';
import { rolloutFixture } from '../supervisors/GOAL-OFFICE-ELANOUS-ROLLOUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'OFFICE-ROLLOUT-EDGE-OFFLINE-MIDWAY',
  title: 'A PC disconnects during installation and returns',
  async run({ recorder }) {
    const { root, dir, targets, plan, artifact } = rolloutFixture(2);
    let online = false;
    let inFlight: unknown;
    const calls: string[] = [];
    const ports: RolloutPorts = {
      artifact,
      install: async target => {
        calls.push(target.id);
        if (target.id === targets[0]!.id && !online) {
          inFlight = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')).rows[0];
          throw new Error('connection lost during install');
        }
        return { status: 'installed', reason: 'installed' };
      },
      probeInstall: async target => { calls.push(`probe:${target.id}`); return online ? 'installed' : null; },
      screen: async () => ({ opened: true, version: plan.version }),
    };
    try {
      const first = await runOfficeRollout({ root, ports });
      assert.deepEqual(inFlight, { id: targets[0]!.id, status: 'needs-human', reason: 'remote-outcome-unknown', version: null });
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), first);
      assert.deepEqual(first.rows[0], { id: targets[0]!.id, status: 'needs-human', reason: 'remote-outcome-unknown', version: null });
      assert.equal(first.rows[1]!.status, 'verified');
      const summary = rolloutSummary(first);
      assert.equal(summary.verified, 1);
      assert.ok(summary.card, 'admin card must expose the unknown remote outcome');
      assert.ok(JSON.stringify(summary.card).includes('remote-outcome-unknown'));
      online = true;
      calls.length = 0;
      const retry = await runOfficeRollout({ root, ports, retry: true });
      assert.deepEqual(calls, [`probe:${targets[0]!.id}`]);
      assert.deepEqual(JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')), retry);
      assert.equal(retry.rows[0]!.status, 'verified');
      assert.equal(rolloutSummary(retry).verified, 2);
      recorder.event('office.rollout.offline-midway', { initial: first.rows[0]!.reason, final: retry.rows[0]!.status });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'offline rollout mismatch', diff: String(error) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
