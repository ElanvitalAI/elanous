import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { holdCanaryProbe } from '../../../worker/canary-probe-hold.js';
import { handCandidates } from '../../../kit/hand-spawn/placement.js';
import { simWorldScenarios as canaryProbeScenarios } from './canary-host-takes-no-tests-rest-c1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-HOLD-GATE-DESK-REFUSAL',
  title: 'Gate desk refuses a held canary until release or expiry',
  async run(ctx) {
    const root = join(ctx.universeRoot, `canary-desk-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const now = Date.now(), at = new Date(now).toISOString();
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn', 'gh', 'codex', 'eln_version', 'userns', 'bwrap', 'mission_launch', 'codex_mirror', 'brain_login', 'gh_auth'] };
    const hosts = ['canary-host', 'other-host'].map(host => ({ host, roles: ['hand' as const], paid: false, paidApproved: false,
      hq: false, source: 'ledger' as const, health: 'healthy' as const, priority: 0, tags: ['role:hand'], state: 'active' as const, registryHealth: 'ready' as const, note: null, ncpu: 32, load1: 0, loadAt: at,
      memAvailGb: 256, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null) }));
    const place = gatePlacement(now, { event() {} }, root, { slots: null, facts: hosts });
    const ask = () => {
      const evidence: { skipped?: Record<string, string>; unavailable?: string } = {};
      const order = place({ purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: hosts.map(f => ({ host: f.host })), evidence });
      return { order: order.sort(), skipped: evidence.skipped ?? {} };
    };
    const release = holdCanaryProbe(root, 'canary-host', Date.now() + 60_000);
    let held: ReturnType<typeof ask>;
    try {
      held = ask();
      assert.deepEqual(held.order, ['other-host'], 'active hold refuses only the canary');
      assert.equal(held.skipped['canary-host'], 'canary probe hold', 'refusal names the hold');
      assert.deepEqual(ask().order, ['other-host'], 'repeated placement respects the hold');
      const hand = handCandidates(hosts, undefined, root);
      assert.deepEqual(hand.eligible, ['other-host'], 'hand placement refuses the canary and keeps the peer');
      assert.ok(hand.refused.includes('canary-host · canary probe hold'), 'hand refusal names the hold');
    } finally { release(); }
    const after = ask();
    assert.deepEqual(after.order, ['canary-host', 'other-host'], 'verdict release restores the canary');
    assert.deepEqual(handCandidates(hosts, undefined, root).eligible.sort(), ['canary-host', 'other-host'], 'hand placement recovers after release');
    const releaseExpired = holdCanaryProbe(root, 'canary-host', now - 1);
    try {
      assert.deepEqual(ask().order, ['canary-host', 'other-host'], 'expired hold restores the canary');
      assert.deepEqual(handCandidates(hosts, undefined, root).eligible.sort(), ['canary-host', 'other-host'], 'hand placement recovers after expiry');
    } finally { releaseExpired(); }
    ctx.recorder.event('canary-hold-gate-desk-refusal', { held, after });
    return { ok: true };
  },
}, {
  id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-C1',
  title: 'Canary hold across shared gate, remote room and hand candidates',
  async run(ctx) {
    const probe = await canaryProbeScenarios[0]!.run(ctx);
    assert.equal(probe.ok, true, 'existing real probe and remote placement stay protected');
    const hand = await simWorldScenarios[0]!.run(ctx);
    assert.equal(hand.ok, true, 'gate and hand candidates reject the hold and recover');
    return { ok: true };
  },
}];
