import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { judgeReadiness, liveReadinessGate, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-SPOT-SINGLE-VOLUME-DATA-DISK-PROOF';
const routes = { 'gate-pregate': 'pregate', 'test-shard': 'tsc', 'fleet-goal': 'ta-launch' } as const;
export function proveSingleVolume(root: string) {
  const now = Date.now(), at = new Date(now).toISOString();
  const policy = loadReadinessPolicy();
  const contract = loadReadinessContract();
  // 출처: cell incident cohort = 15 spots, 120 GiB free on one root volume.
  const count = 15, freeGb = 120;
  const host = (n: number, free = freeGb, fixed = false, data = false): HostFact => {
    const nowSec = Math.floor(now / 1000);
    const judged = judgeReadiness({ epoch: '1', tailnet: 'ok', bun: '1', node: 'v99.0.0', git: 'git', repo: '/source',
      modules: '/source', native: 'ok', root_free_kb: String(free * 1048576), disk_free_kb: String(free * 1048576),
      mem_total_kb: String(128 * 1048576), root_scratch: data ? 'failed' : 'ok', data_disk: data ? 'ok' : 'failed',
      gate_mirror: 'ok', gate_mirror_main: '0'.repeat(40), gate_mirror_main_epoch: String(nowSec), gate_mirror_now: String(nowSec),
      gate_runtime: 'ok', pty_spawn: 'ok', work_tree: 'true', origin_url: 'https://example.invalid/elanous-agent.git',
      git_name: 'worker', git_email: 'worker@example.invalid',
      worker_identity: 'ok', impl_role: 'ok', gate_role: 'ok', relay_status: 'ok', unheld: 'ok', tailnet_name: 'ok',
    }, policy, 0, null, { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS });
    const readiness = { ...judged, at, repoLagH: 0 };
    return { host: `worker-${n}`, roles: ['hand', 'gate', 'test-shard'], paid: true, paidApproved: true,
      tags: [fixed ? 'billing:fixed' : 'billing:spot', 'role:hand', 'role:gate', 'role:test-shard'],
      source: 'ledger', hq: false, health: 'healthy', registryHealth: 'ready', priority: 0, note: null,
      ncpu: 32, memAvailGb: 128, loadAt: at, load1: 0.1, diskFreeMb: free * 1024,
      readiness, capability: healMeasurements(readiness, null) };
  };
  const spots = Array.from({ length: count }, (_, n) => host(n));
  const normalize = (hosts: readonly HostFact[]) => resolveFacts({ now: new Date(now), ledger: null, policy: {},
    actors: hosts.map(f => ({ id: 'host:' + f.host, host: f.host, kind: 'host', state: 'ready', declaredState: 'on', reason: null,
      meta: { ...f, factsAt: at, registryState: 'active' } })),
  }).hosts;
  const run = (hosts: readonly HostFact[], action: keyof typeof routes) => {
    const facts = normalize(hosts), events: Record<string, unknown>[] = [];
    const order = gatePlacement(now, { event: e => events.push(e) }, root, { facts, slots: null, evidence: facts })({
      action, purpose: routes[action], kind: action, candidates: facts.map(f => ({ host: f.host })),
    });
    return { order, events };
  };
  for (const action of Object.keys(routes) as (keyof typeof routes)[]) {
    const bundle = contract.placement!.actions[action]!.bundle!;
    for (const f of spots) assert.ok(capabilityView(f, now, contract).bundles.includes(bundle), `${action}: root alternative missing`);
    const green = run(spots, action);
    assert.equal(green.order.length, count);
    assert.ok(!green.events.some(e => e.ev === 'bundle-binding-canary'), 'healthy alternative must not need a canary exemption');
    // Small fixed root and below-floor spot remain excluded, even if the binding becomes informational.
    const lowSpot = host(count, policy.minFreeGb / 2), lowFixed = host(count + 1, policy.minFreeGb / 2, true);
    const edge = run([...spots, lowSpot, lowFixed], action);
    assert.equal(edge.order.length, count);
    const skipped = edge.events.at(-1)!.skipped as Record<string, string>;
    assert.match(skipped[lowSpot.host]!, /not-ready|disk floor/);
    assert.match(skipped[lowFixed.host]!, /not-ready|disk floor|outside fixed fallback/);
    // A fixed VM cannot borrow the spot alternative even with enough free root space.
    assert.ok(!capabilityView(host(count + 2, freeGb, true), now, contract).bundles.includes(bundle));
  }
  // Mixed topology: promotion from data-volume hosts must not close the single-volume spots.
  const mixed = normalize([...spots, host(count, freeGb, false, true), host(count + 1, freeGb, false, true)]);
  assert.ok(liveReadinessGate(now, mixed).contract?.promoted?.get('spot-vm')?.includes('data_disk'));
  assert.equal(run(mixed, 'gate-pregate').order.length, mixed.length);
  // Mutate the proposed contract, not production state: every bundle would reject all 15 spots.
  const previous = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
  const raw = parse(readFileSync(readinessContractPath(), 'utf8'));
  delete raw.spot_substitutions;
  const path = join(root, 'data-only.yaml');
  writeFileSync(path, stringify(raw));
  try {
    process.env.ELANOUS_RESOURCE_READINESS_POLICY = path;
    const strict = loadReadinessContract();
    for (const action of Object.keys(routes) as (keyof typeof routes)[]) {
      const binding = strict.placement!.actions[action]!;
      assert.equal(spots.filter(f => capabilityView(f, now, strict).bundles.includes(binding.bundle!)).length, 0);
      const guarded = run(spots, action);
      assert.equal(guarded.order.length, count, 'binding canary must keep placing');
      const alarm = guarded.events.find(e => e.ev === 'bundle-binding-canary');
      assert.ok(alarm);
      assert.equal(alarm.before, count); assert.equal(alarm.after, 0);
      assert.equal(alarm.mode, 'informational');
      assert.deepEqual(alarm.to, ['GUARDIAN', binding.owner_cell]);
      assert.ok(failures(root).some(row => row.ref === 'fleet-capacity' && row.status === 'routed' && row.evidence?.includes(binding.owner_cell!)));
    }
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY;
    else process.env.ELANOUS_RESOURCE_READINESS_POLICY = previous;
  }
  return { spots: count, actions: Object.keys(routes), canaryDropPercent: 100 };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Single-volume spots and bundle binding canary',
  async run({ universeRoot, recorder }) {
    try { recorder.event('single-volume.proof', proveSingleVolume(universeRoot)); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
