// FAIL-STRUCT-80CACEA6137A0BDB26FB-1490 — Bind cheap-check to B-CHEAP-CHECK so spot workers do not trigger B-HAND canary
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { failures } from '../../../kit/failure-inbox/index.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract, readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { type SimWorldScenario } from '../types.js';

function makeSpotWorker(now: number, opts: { host: string; gateMirror?: boolean; workTree?: boolean; gitIdentity?: boolean; elnVersion?: string }): HostFact {
  const at = new Date(now).toISOString();
  const free = 120;
  const policy = loadReadinessPolicy();
  const judged = judgeReadiness({
    epoch: '1',
    tailnet: 'ok',
    bun: '1',
    node: 'v99.0.0',
    git: 'git',
    repo: '/source',
    modules: '/source',
    native: 'ok',
    root_free_kb: String(free * 1048576),
    disk_free_kb: String(free * 1048576),
    mem_total_kb: String(128 * 1048576),
    root_scratch: 'ok',
    data_disk: 'failed',
    gate_mirror: opts.gateMirror === false ? 'failed' : 'ok',
    pty_spawn: 'ok',
    unheld: 'ok',
    tailnet_name: 'ok',
    ...(opts.workTree ? { work_tree: 'true' } : {}),
    ...(opts.gitIdentity ? { git_name: 'worker', git_email: 'worker@example.invalid' } : {}),
    ...(opts.elnVersion ? { eln_version: opts.elnVersion } : {}),
  }, policy, 0);
  const readiness = { ...judged, at, repoLagH: 0 };
  return {
    host: opts.host,
    roles: ['hand'],
    paid: true,
    paidApproved: true,
    preemptible: true,
    tags: ['billing:spot', 'role:hand'],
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
    capability: healMeasurements(readiness, null),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-80CACEA6137A0BDB26FB-1490',
    title: 'Bind cheap-check to B-CHEAP-CHECK so spot workers do not trigger B-HAND canary',
    async run(ctx) {
      const now = Date.now();
      const contract = loadReadinessContract();
      const cheapProfile = contract.placement?.actions['cheap-check'];
      assert.equal(cheapProfile?.bundle, 'B-CHEAP-CHECK');
      assert.equal(cheapProfile?.owner_cell, 'CHEAP-CHECK-OWN-LANE');

      // Spot worker from the incident cohort: ready for cheap-check (gate_mirror + pty_spawn + root_disk/root_scratch),
      // without hand-tab's work_tree / git_identity / eln_version.
      const spot = makeSpotWorker(now, { host: 'spot-aws-12212231-d4a8680c' });
      const view = capabilityView(spot, now, contract);
      assert.ok(view.bundles.includes('B-CHEAP-CHECK'), 'spot worker must satisfy B-CHEAP-CHECK');
      assert.ok(!view.bundles.includes('B-HAND'), 'hand-tab B-HAND must still require work_tree, git_identity, eln_version');
      assert.equal(view.parity.find(p => p.action === 'cheap-check')?.ready, true);
      assert.equal(view.parity.find(p => p.action === 'hand-tab')?.ready, false);

      // 1. Repaired placement places cheap-check on the spot worker with zero bundle-binding-canary or failure-inbox rows.
      const repairedRoot = join(ctx.universeRoot, 'repaired');
      mkdirSync(repairedRoot, { recursive: true });
      const events: Record<string, unknown>[] = [];
      const order = gatePlacement(now, { event: e => events.push(e) }, repairedRoot, { facts: [spot], slots: null, evidence: [spot] })({
        action: 'cheap-check',
        kind: 'cheap-check',
        purpose: 'cheap-check',
        candidates: [{ host: spot.host }],
      });
      assert.deepEqual(order, [spot.host]);
      assert.equal(events.some(e => e.ev === 'bundle-binding-canary'), false);
      assert.equal(failures(repairedRoot).length, 0);

      // 2. A spot worker missing a real cheap-check requirement (gate_mirror) is still flagged under B-CHEAP-CHECK.
      const broken = makeSpotWorker(now, { host: 'spot-missing-mirror', gateMirror: false });
      const brokenView = capabilityView(broken, now, contract);
      const brokenParity = brokenView.parity.find(p => p.action === 'cheap-check');
      assert.equal(brokenParity?.ready, false);
      assert.ok(brokenParity?.missing.some(m => m.includes('gate_mirror')));

      // 3. Edge E1: reverting cheap-check.bundle back to B-HAND reproduces the exact incident alarm and failure row.
      const revertedRoot = join(ctx.universeRoot, 'reverted');
      mkdirSync(revertedRoot, { recursive: true });
      const revertedPath = join(revertedRoot, 'resource-readiness.yaml');
      const raw = parse(readFileSync(readinessContractPath(), 'utf8'));
      raw.placement.actions['cheap-check'].bundle = 'B-HAND';
      writeFileSync(revertedPath, stringify(raw));
      const previous = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
      process.env.ELANOUS_RESOURCE_READINESS_POLICY = revertedPath;
      try {
        const revertedEvents: Record<string, unknown>[] = [];
        gatePlacement(now, { event: e => revertedEvents.push(e) }, revertedRoot, { facts: [spot], slots: null, evidence: [spot] })({
          action: 'cheap-check',
          kind: 'cheap-check',
          purpose: 'cheap-check',
          candidates: [{ host: spot.host }],
        });
        const alarm = revertedEvents.find(e => e.ev === 'bundle-binding-canary');
        assert.equal(alarm?.action, 'cheap-check');
        assert.equal(alarm?.bundle, 'B-HAND');
        assert.equal(alarm?.owner_cell, 'CHEAP-CHECK-OWN-LANE');
        assert.deepEqual(alarm?.dropped, [spot.host]);
        const routed = failures(revertedRoot);
        assert.equal(routed.length, 1);
        assert.match(routed[0]!.line, /Bundle binding informational: cheap-check\/B-HAND; repair CHEAP-CHECK-OWN-LANE and remeasure/);
      } finally {
        if (previous === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY;
        else process.env.ELANOUS_RESOURCE_READINESS_POLICY = previous;
      }

      ctx.recorder.event('cheap-check.bundle.repaired', {
        host: spot.host,
        bundle: cheapProfile?.bundle,
        order,
        repairedFailures: failures(repairedRoot).length,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
      return { ok: true };
    },
  },
];
