// FAIL-STRUCT-9894575C24FB63230820-799 — Informational B-SHARD bundle binding keeps one HEAL handoff without repeat escalation
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
import { hostDispatchLedgerPath } from '../../../kit/resource-facts/host-spread.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { failures, promoteRepeatFailures, recordHealResult, requestFleetHeal } from '../../../kit/failure-inbox/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const REPEAT_STRUCTURAL_MIN = 3;

function shardHost(host: string, now: number, dataDisk: boolean): HostFact {
  const at = new Date(now).toISOString();
  const policy = loadReadinessPolicy();
  const free = 120;
  const judged = judgeReadiness({
    epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source',
    modules: '/source', native: 'ok', root_free_kb: String(free * 1048576), disk_free_kb: String(free * 1048576),
    mem_total_kb: String(128 * 1048576), root_scratch: dataDisk ? 'ok' : 'failed', data_disk: dataDisk ? 'ok' : 'failed',
    gate_mirror: 'ok', gate_mirror_main: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', gate_mirror_main_epoch: '1000', gate_mirror_now: '1001',
    gate_runtime: 'ok', pty_spawn: 'ok', work_tree: 'true', git_name: 'worker', git_email: 'worker@example.invalid',
    worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', relay_status: 'ok', unheld: 'ok', tailnet_name: 'ok',
  }, policy, 0, null, { hqVersion: null, maxPatchLag: 0, mirrorMaxMainAgeS: 14400 });
  const readiness = { ...judged, at, repoLagH: 0 };
  const capability = healMeasurements(readiness, null);
  // Legacy readiness may be present while the bundle's independent evidence is missing.
  if (!dataDisk) delete capability.gate_mirror;
  return {
    host, roles: ['gate', 'test-shard'], paid: true, paidApproved: true, preemptible: true,
    tags: ['billing:spot', 'role:gate', 'role:test-shard'],
    source: 'ledger', hq: false, health: 'healthy', registryHealth: 'ready', priority: 0, note: null,
    ncpu: 32, memAvailGb: 128, loadAt: at, load1: 0.1, diskFreeMb: free * 1024,
    readiness, capability,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-9894575C24FB63230820-799',
    title: 'Informational B-SHARD bundle binding keeps one HEAL handoff without repeat escalation',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.now();
      const broken = shardHost('aws11', now, false);
      // Guard the market path as well as the eventual placement outcome.
      assert.equal(broken.preemptible, true);
      assert.ok(broken.tags?.includes('billing:spot'));
      assert.equal(capabilityView(broken, now).tier, 'spot');
      assert.equal(capabilityView(broken, now).bundles.includes('B-SHARD'), false);
      const runPlacement = (facts: HostFact[], atNow = now) => {
        const events: Record<string, unknown>[] = [];
        const place = gatePlacement(atNow, { event: e => events.push(e) }, root, { facts, slots: null, evidence: facts });
        const order = place({ action: 'test-shard', kind: 'test-shard', purpose: 'tsc', candidates: facts.map(f => ({ host: f.host })) });
        return { order, alarm: events.find(e => e.ev === 'bundle-binding-canary') };
      };

      // Inject repeated informational test-shard/B-SHARD drops on aws11 beyond repeat_structural_min.
      for (let i = 0; i <= REPEAT_STRUCTURAL_MIN; i++) {
        const { order, alarm } = runPlacement([broken]);
        assert.deepEqual(order, ['aws11']);
        assert.ok(alarm);
        assert.equal(alarm.ev, 'bundle-binding-canary');
        assert.equal(alarm.action, 'test-shard');
        assert.equal(alarm.bundle, 'B-SHARD');
        assert.equal(alarm.owner_cell, 'SPOT-TRAIN-SHARD-WORKER');
        assert.equal(alarm.mode, 'informational');
        assert.equal(alarm.before, 1);
        assert.equal(alarm.after, 0);
        assert.equal(alarm.max_drop_percent, 50);
        assert.deepEqual(alarm.dropped, ['aws11']);
      }

      const bindingRows = failures(root).filter(r => {
        try { return JSON.parse(r.evidence ?? '{}').action === 'test-shard'; } catch { return false; }
      });
      assert.equal(bindingRows.length, 1);
      assert.equal(bindingRows[0]!.owner, 'HEAL');
      assert.equal(bindingRows[0]!.count, 1);
      assert.equal(bindingRows[0]!.line, 'Bundle binding informational: test-shard/B-SHARD; repair SPOT-TRAIN-SHARD-WORKER and remeasure');

      // Real repeated non-informational failure still promotes, while test-shard/B-SHARD does not.
      let realId = '';
      for (let i = 0; i < REPEAT_STRUCTURAL_MIN; i++) {
        realId = requestFleetHeal(root, now, 'Shard worker disk exhausted', '{"mode":"enforced"}');
      }
      const promoted: string[] = [];
      promoteRepeatFailures(root, now, (_, cell) => { promoted.push(cell.id); });
      assert.deepEqual(promoted, ['FAIL-STRUCT-' + realId]);

      // Remeasuring aws11 after repair clears the canary and lets HEAL close the handoff.
      const repaired = shardHost('aws11', now + 1000, true);
      assert.equal(capabilityView(repaired, now + 1000).tier, 'spot');
      assert.equal(capabilityView(repaired, now + 1000).bundles.includes('B-SHARD'), true);
      const clean = runPlacement([repaired], now + 1000);
      assert.deepEqual(clean.order, ['aws11']);
      assert.equal(clean.alarm, undefined);
      const dispatchBeforeRoomQuery = readFileSync(hostDispatchLedgerPath(root), 'utf8');
      const rooms: Record<string, import('../../../kit/gate-desk/placement.js').PlacementRoom> = {};
      gatePlacement(now + 1000, { event() {} }, root, { facts: [repaired], slots: null, evidence: [repaired] })({
        action: 'test-shard', kind: 'test-shard', purpose: 'tsc', candidates: [{ host: repaired.host }], rooms });
      assert.equal(readFileSync(hostDispatchLedgerPath(root), 'utf8'), dispatchBeforeRoomQuery, 'a room query is not a host selection');
      const dispatchPath = hostDispatchLedgerPath(root);
      renameSync(dispatchPath, dispatchPath + '.saved');
      mkdirSync(dispatchPath);
      try {
        assert.deepEqual(runPlacement([repaired], now + 1000).order, [], 'an unrecordable selection is not returned');
      } finally {
        rmdirSync(dispatchPath);
        renameSync(dispatchPath + '.saved', dispatchPath);
      }
      assert.deepEqual(runPlacement([repaired], now + 1000).order, ['aws11'], 'selection recovers when recording is restored');
      assert.equal(recordHealResult(root, bindingRows[0]!.id, now + 1000, 'B-SHARD ready on aws11', '', bindingRows[0]!.count), true);

      ctx.recorder.event('b-shard-canary', {
        observations: REPEAT_STRUCTURAL_MIN + 1,
        bindingCount: bindingRows[0]!.count,
        promoted,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0 });
      return { ok: true };
    },
  },
];
