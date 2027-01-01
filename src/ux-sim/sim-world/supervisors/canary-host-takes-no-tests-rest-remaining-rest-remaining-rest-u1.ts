// CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-U1 — Every placement door refuses a held canary host until verdict or expiry while peers stay eligible
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewPlacement } from '../../../agent-substrate/review-placement.js';
import { fleetResourceRoom, fleetRoomReader, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { hostAllowed, hostsFor, pickHost, ROUTE_PURPOSES } from '../../../kit/resource-facts/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { holdCanaryProbe } from '../../../worker/canary-probe-hold.js';
import { batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { fenceRailInstall } from '../../../worker/fleet-canary-ledger.js';
import { probeAfterHQ } from '../../../worker/fleet-canary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-U1',
    title: 'Every placement door refuses a held canary host until verdict or expiry while peers stay eligible',
    async run(ctx) {
      const root = join(ctx.universeRoot, `canary-u1-${ctx.seed}-${ctx.engine}`);
      mkdirSync(root, { recursive: true });
      const now = Date.now(), at = new Date(now).toISOString(), sha = 'b'.repeat(40);
      const readiness = {
        verdict: 'ready' as const, at, failed: [], repoLagH: 0,
        passed: [
          'base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity',
          'data_disk', 'root_disk', 'unheld', 'tailnet_name', 'repo_fresh',
          'relay_status', 'pty_spawn', 'gh', 'codex', 'eln_version', 'userns',
          'bwrap', 'mission_launch', 'codex_mirror', 'brain_login', 'gh_auth',
          'gate_runtime', 'gate_role', 'gate_mirror',
        ],
      };
      const facts = resolveFacts({
        policy: null,
        actors: ['canary-host', 'other-host'].map(host => ({
          id: 'host:' + host, kind: 'host' as const, host,
          declaredState: 'on' as const, state: 'on' as const, reason: null,
          meta: { tags: ['os:linux', 'role:hand', 'role:test-shard'], registryHealth: 'ready', health: 'healthy' },
        })),
      });
      const hosts = ['canary-host', 'other-host'].map(host => ({
        host, roles: ['gate' as const, 'test' as const, 'hand' as const, 'review' as const, 'burst' as const],
        paid: false, paidApproved: false, hq: false, source: 'ledger' as const,
        health: 'healthy' as const, priority: 0, tags: ['role:hand', 'role:test-shard'],
        state: 'active' as const, registryHealth: 'ready' as const, note: null,
        ncpu: 32, load1: 0, loadAt: at, memAvailGb: 256, diskFreeMb: 65536,
        readiness, capability: healMeasurements(readiness, null),
      }));
      const world = { ...facts, hosts };
      const probeHost = (host: string) => ({ host, reachable: true, load1: 0, ncpu: 32, diskFreeMb: 65536 });
      const checkDoors = (atMs: number, expectedHeld: boolean, label: string) => {
        for (const purpose of ROUTE_PURPOSES) {
          for (const explain of [false, true]) {
            const evidence: { skipped?: Record<string, string> } = {};
            const order = gatePlacement(atMs, { event() {} }, root, { slots: null, facts: hosts })({
              purpose, kind: 'fleet-batch', candidates: [{ host: 'canary-host' }, { host: 'other-host' }],
              evidence, explain,
            });
            if (expectedHeld) {
              assert.deepEqual(order, ['other-host'], `${label}: gatePlacement(${purpose}, explain=${explain}) refuses canary and keeps peer`);
              assert.equal(evidence.skipped?.['canary-host'], 'canary probe hold', `${label}: gatePlacement(${purpose}, explain=${explain}) names hold`);
            } else {
              assert.deepEqual(order.slice().sort(), ['canary-host', 'other-host'], `${label}: gatePlacement(${purpose}, explain=${explain}) accepts both`);
            }
          }
          const ineligible: Record<string, string> = {};
          const listed = hostsFor(purpose, {
            facts: world, stateRoot: root, nowMs: atMs, probe: probeHost,
            hqOwn: () => 1, hqSeen: () => 1,
            onIneligible: row => { ineligible[row.host] = row.why; },
          });
          if (expectedHeld) {
            assert.deepEqual(listed, ['other-host'], `${label}: hostsFor(${purpose}) refuses canary and keeps peer`);
            assert.equal(ineligible['canary-host'], 'canary probe hold', `${label}: hostsFor(${purpose}) names hold`);
          } else {
            assert.deepEqual(listed.slice().sort(), ['canary-host', 'other-host'], `${label}: hostsFor(${purpose}) accepts both`);
          }
        }
        const picked = pickHost('pregate', {
          facts: world, stateRoot: root, nowMs: atMs, leaseFull: new Set(), recordDispatch: false, probe: probeHost,
        });
        if (expectedHeld) {
          assert.equal(picked.host, 'other-host', `${label}: pickHost chooses peer`);
          assert.ok(picked.skipped.some(s => s.host === 'canary-host' && s.why === 'canary probe hold'), `${label}: pickHost names hold`);
        } else {
          assert.ok(picked.candidates.includes('canary-host') && picked.candidates.includes('other-host'), `${label}: pickHost admits both`);
        }
        const allowedCanary = hostAllowed('canary-host', 'tsc', world, atMs, root);
        const allowedPeer = hostAllowed('other-host', 'tsc', world, atMs, root);
        assert.equal(allowedCanary?.ok, !expectedHeld, `${label}: hostAllowed(canary-host)`);
        if (expectedHeld) assert.equal(allowedCanary?.why, 'canary probe hold', `${label}: hostAllowed names hold`);
        assert.equal(allowedPeer?.ok, true, `${label}: hostAllowed(other-host) stays eligible`);
        const remote = batchRemoteRoom('hq', loadFleetBatchPolicy(), { facts: world, stateRoot: root, now: new Date(atMs) });
        if (expectedHeld) {
          assert.deepEqual(Object.keys(remote.slots), ['other-host'], `${label}: batchRemoteRoom refuses canary and keeps peer`);
          assert.ok(remote.skipped.some(s => /canary-host: canary probe hold/.test(s)), `${label}: batchRemoteRoom names hold`);
        } else {
          assert.deepEqual(Object.keys(remote.slots).sort(), ['canary-host', 'other-host'], `${label}: batchRemoteRoom accepts both`);
        }
      };

      fenceRailInstall(root, 'rail-1', sha, 0);
      let checkedDuringProbe = false;
      let probeError: unknown;
      await probeAfterHQ(root, 'rail-1', sha, {
        facts: world,
        device: () => {
          try {
            checkedDuringProbe = true;
            checkDoors(now, true, 'during-probe');
            const reader = fleetRoomReader(now, root, { slots: null, facts: hosts }, { event() {} });
            assert.equal(reader('canary-host', 0).why, 'canary probe hold', 'fleetRoomReader refuses canary');
            assert.ok(reader('other-host', 0).slots > 0, 'fleetRoomReader keeps peer');
            assert.equal(
              fleetResourceRoom('canary-host', 0, 'child-harness', now, root, { slots: null, facts: hosts }, { event() {} }).why,
              'canary probe hold',
              'fleetResourceRoom refuses canary',
            );
            const review = decideReviewPlacement(
              {
                localHost: 'hq', localCap: 0, env: {} as NodeJS.ProcessEnv, hostsTriedMax: 2,
                hosts: [
                  { host: 'canary-host', cap: 2, inflight: 0, load1: 0, ncpu: 32 },
                  { host: 'other-host', cap: 2, inflight: 0, load1: 0, ncpu: 32 },
                ],
              },
              gatePlacement(now, { event() {} }, root, { slots: null, facts: hosts }),
            );
            assert.equal(review.kind, 'remote', 'review placement still finds peer');
            if (review.kind === 'remote') assert.deepEqual(review.hosts, ['other-host'], 'review placement refuses canary');
          } catch (error) {
            probeError = error;
          }
          throw Error('fake probe verdict');
        },
      }, () => true, ['canary-host']);

      if (probeError) throw probeError;
      assert.ok(checkedDuringProbe, 'real probe entry point ran');
      checkDoors(now, false, 'after-verdict');

      const expiry = Date.now() + 60_000;
      const release = holdCanaryProbe(root, 'canary-host', expiry);
      try {
        checkDoors(expiry - 1, true, 'before-end-time');
        checkDoors(expiry, false, 'at-end-time');
      } finally { release(); }

      // Fixed fallback slot selection must skip a held canary host so the peer still gets the slot.
      const fixedHosts = hosts.map(h => ({ ...h, paid: true, paidApproved: true }));
      const holdFixed = holdCanaryProbe(root, 'canary-host', Date.now() + 60_000);
      try {
        const evidence: { skipped?: Record<string, string> } = {};
        const order = gatePlacement(Date.now(), { event() {} }, root, { slots: null, facts: fixedHosts })({
          purpose: 'ta-launch', kind: 'fleet-batch', candidates: fixedHosts.map(h => ({ host: h.host })), evidence,
        });
        assert.deepEqual(order, ['other-host'], 'fixed fallback selects peer when canary is held');
        assert.equal(evidence.skipped?.['canary-host'], 'canary probe hold', 'fixed fallback names hold');
      } finally { holdFixed(); }

      ctx.recorder.event('canary-host-takes-no-tests-u1', { checkedDuringProbe: true });
      return { ok: true };
    },
  },
];
