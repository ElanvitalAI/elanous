// FAIL-STRUCT-170CD2E200F52C3B10FF-798 — Review B-REVIEW informational canary does not repeat-escalate
// Drives gatePlacement, capabilityView/healMeasurements, and failure-inbox promotion against fake devices in ctx.universeRoot.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { failures, promoteRepeatFailures, requestFleetHeal } from '../../../kit/failure-inbox/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-170CD2E200F52C3B10FF-798',
    title: 'Review B-REVIEW informational canary does not repeat-escalate',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.now();
      const at = new Date(now).toISOString();
      const policy = loadReadinessPolicy();
      const repeatIterations = 5;

      const makeHost = (host: string, market: 'fixed' | 'spot', opts: { brainLogin?: boolean; relayStatus?: boolean; staleBrain?: boolean }): HostFact => {
        const free = 120;
        const judged = judgeReadiness({
          epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source',
          modules: '/source', native: 'ok', root_free_kb: String(free * 1048576), disk_free_kb: String(free * 1048576),
          mem_total_kb: String(128 * 1048576), root_scratch: 'ok', data_disk: 'ok',
          gate_mirror: 'ok', gate_runtime: 'ok', pty_spawn: 'ok', work_tree: 'true',
          git_name: 'worker', git_email: 'worker@example.invalid',
          worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', unheld: 'ok', tailnet_name: 'ok',
          gh: 'ok', codex: 'ok', gh_auth: 'ok',
          brain_login: opts.brainLogin ? 'ok' : 'failed',
          relay_status: opts.relayStatus ? 'ok' : 'failed',
        }, policy, 0);
        const readiness = { ...judged, at, repoLagH: 0 };
        const capability = healMeasurements(readiness, null);
        if (opts.staleBrain) {
          delete capability.brain_login;
        }
        return {
          host,
          roles: ['hand', 'gate', 'review'],
          paid: true,
          paidApproved: true,
          preemptible: market === 'spot',
          tags: [market === 'spot' ? 'billing:spot' : 'billing:fixed', 'role:hand', 'role:gate', 'role:review'],
          source: 'ledger',
          hq: false,
          health: 'healthy',
          registryHealth: 'ready',
          priority: 0,
          note: null,
          ncpu: 32,
          memAvailGb: 128,
          loadAt: at,
          load1: 0.1,
          diskFreeMb: free * 1024,
          readiness,
          capability,
        };
      };

      const runReview = (facts: HostFact[]) => {
        const events: Record<string, unknown>[] = [];
        const place = gatePlacement(now, { event: e => events.push(e) }, root, { facts, slots: null, evidence: facts });
        const order = place({ action: 'review', kind: 'review', purpose: 'review', candidates: facts.map(({ host }) => ({ host })) });
        return { order, alarm: events.find(e => e.ev === 'bundle-binding-canary') };
      };

      try {
        // 1. Fixed host (aws11) passes readiness for review, but lacks fresh brain_login capability measurement.
        // Informational canary fires without dropping capacity, and repeating it keeps count=1.
        const missingCap = makeHost('aws11', 'fixed', { brainLogin: true, staleBrain: true });
        for (let i = 0; i < repeatIterations; i++) {
          const { order, alarm } = runReview([missingCap]);
          assert.deepEqual(order, ['aws11']);
          assert.ok(alarm, 'expected informational bundle-binding-canary alarm');
          assert.equal(alarm.action, 'review');
          assert.equal(alarm.bundle, 'B-REVIEW');
          assert.equal(alarm.owner_cell, 'SPOT-REVIEW-BODY-CAPS');
          assert.equal(alarm.mode, 'informational');
          assert.equal(alarm.before, 1);
          assert.equal(alarm.after, 0);
          assert.deepEqual(alarm.dropped, ['aws11']);
          assert.match(String((alarm.reasons as Record<string, unknown>).aws11), /B-REVIEW/);
        }

        const reviewRows = failures(root).filter(r => {
          try { return JSON.parse(r.evidence ?? '').bundle === 'B-REVIEW'; } catch { return false; }
        });
        assert.equal(reviewRows.length, 1);
        assert.equal(reviewRows[0]!.owner, 'HEAL');
        assert.equal(reviewRows[0]!.count, 1, 'repeated informational B-REVIEW canary must not inflate count');

        // 2. Restoring B-REVIEW capability on fixed (brain_login) and spot (relay_status) clears the canary.
        const restoredFixed = makeHost('aws11', 'fixed', { brainLogin: true });
        assert.deepEqual(runReview([restoredFixed]), { order: ['aws11'], alarm: undefined });

        const healthySpot = makeHost('spot-1', 'spot', { relayStatus: true });
        assert.deepEqual(runReview([healthySpot]), { order: ['spot-1'], alarm: undefined });

        // 3. Replay a legacy pre-fix 170CD2E200F52C3B10FF-798 row (no reasons, count=102) and verify
        // promoteRepeatFailures skips it while still promoting a real repeated failure.
        const legacy = reviewRows[0]!;
        const legacyEv = JSON.parse(legacy.evidence!);
        delete legacyEv.reasons;
        appendFileSync(
          join(root, 'failure-inbox.jsonl'),
          JSON.stringify({ ...legacy, evidence: JSON.stringify(legacyEv), count: 102 }) + '\n',
        );

        let realId = '';
        for (let i = 0; i < repeatIterations; i++) {
          realId = requestFleetHeal(root, now, 'Capacity exhausted', '{"mode":"informational"}');
        }
        const promoted: string[] = [];
        promoteRepeatFailures(root, now, (_, cell) => { promoted.push(cell.id); });
        assert.deepEqual(promoted, ['FAIL-STRUCT-' + realId]);

        ctx.recorder.event('review.binding.proof', {
          iterations: repeatIterations,
          informationalCount: reviewRows[0]!.count,
          promoted,
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
      }
    },
  },
];
