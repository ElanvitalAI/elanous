// FAIL-STRUCT-657C4984EACA2DA388E3-813 — Fixed gate host aws11 B-PREGATE capability gap deduplicates and clears when data_disk is restored and remeasured
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'aws11';
const EXPECTED_LINE = `Capability gap ${HOST}/B-PREGATE: restore granted abilities and remeasure.`;

function makeHostFact(readiness?: ReadinessRow, capability?: unknown): HostFact {
  return {
    host: HOST,
    roles: ['gate'],
    tags: ['role:gate', 'billing:fixed'],
    paid: true,
    paidApproved: true,
    preemptible: false,
    hq: false,
    health: 'healthy',
    registryHealth: 'ready',
    priority: 0,
    ncpu: null,
    note: null,
    source: 'ledger',
    state: 'active',
    ...(readiness ? { readiness } : {}),
    ...(capability ? { capability } : {}),
  };
}

function makeProbe(nowMs: number, dataDiskOk: boolean): SshResult {
  return {
    status: 0,
    stderr: '',
    startMs: nowMs,
    endMs: nowMs,
    stdout: Object.entries({
      os: 'Linux',
      arch: 'aarch64',
      bun: '1.4.2',
      node: 'v25.8.2',
      git: 'git version 2.43.0',
      tailnet: 'ok',
      repo: '/synthetic/work',
      modules: '/synthetic/work',
      native: 'ok',
      root_free_kb: '209715200',
      disk_free_kb: '209715200',
      mem_total_kb: '33554432',
      epoch: String(nowMs / 1000),
      gate_runtime: 'ok',
      gate_mirror: 'ok',
      pty_spawn: 'ok',
      root_scratch: 'ok',
      data_disk: dataDiskOk ? 'ok' : 'missing',
      brain_auth: 'ok',
      work_tree: 'true',
      origin_url: 'https://example.invalid/repo.git',
      git_name: 'Synthetic',
      git_email: 'synthetic@example.invalid',
      tailnet_name: 'ok',
      remote_peer: 'ok',
    }).map(([k, v]) => `${k}=${v}`).join('\n'),
  };
}

export async function proveFailStruct657C4984EACA2DA388E3_813(root: string) {
  let nowMs = Date.parse('2026-12-23T09:00:00Z');
  const policy = loadReadinessPolicy();

  // U1: Repeated sweeps with missing data_disk on fixed gate host aws11 must deduplicate (count === 1) and never promote.
  const mainRoot = join(root, 'main');
  mkdirSync(mainRoot, { recursive: true });
  const ledger = resourceLedgerPath(mainRoot);
  const state = { dataDiskOk: false };
  let currentReadiness: ReadinessRow | undefined;
  let currentCapability: unknown;
  const facts = (): HostFact[] => [makeHostFact(currentReadiness, currentCapability)];

  const deps = (canRepair: boolean): SweepDeps => ({
    policy,
    done: null,
    hosts: facts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    inboxRoot: mainRoot,
    ssh: async () => makeProbe(nowMs, state.dataDiskOk),
    apply: async () => {
      if (!canRepair) return false;
      state.dataDiskOk = true;
      return true;
    },
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      const written = liveWriteRows(rows, ledger, new Date(nowMs));
      for (const { row } of rows) {
        currentReadiness = row;
        currentCapability = healMeasurements(row, currentCapability);
      }
      return written;
    },
  });

  for (let i = 0; i < 5; i++) {
    nowMs += 300_000;
    const rep = await sweepReadiness(deps(false));
    assert.deepEqual(rep.writeFailed, []);
    const gap = rep.results[0]?.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE');
    assert.deepEqual(gap?.missing, ['data_disk']);
    assert.equal(gap?.recipes[0]?.id, 'runtime');
  }
  const standing = failures(mainRoot).filter(r => r.line === EXPECTED_LINE);
  assert.equal(standing.length, 1);
  assert.equal(standing[0]!.count, 1, 'repeated sweeps of the same open capability gap must not inflate count');
  const promoted: string[] = [];
  promoteRepeatFailures(mainRoot, nowMs, (_, cell) => promoted.push(cell.id));
  assert.deepEqual(promoted, []);

  // C1: Restoring data_disk and remeasuring resolves aws11/B-PREGATE, restores granted gate ability, and closes the gap.
  nowMs += 60_000;
  const healed = await healTick(mainRoot, deps(true), facts);
  assert.equal(healed.resolved, 1);
  const closed = failures(mainRoot).find(r => r.id === standing[0]!.id);
  assert.equal(closed?.status, 'closed');
  assert.match(closed?.proof ?? '', /^host ready aws11\/B-PREGATE measured /);

  const actor = foldWorld(readResourceLedger(ledger), new Date(nowMs)).actors.find(a => a.host === HOST);
  const restoredHost = makeHostFact(actor?.meta.readiness as ReadinessRow | undefined, actor?.meta.capability);
  const view = capabilityView(restoredHost, nowMs);
  assert.ok(view.bundles.includes('B-PREGATE'), 'B-PREGATE must be restored after data_disk remeasurement');
  assert.ok(view.roles.includes('gate'), 'granted gate ability must be restored');

  // Repeated sweeps after restoration must not reopen or recur.
  for (let i = 0; i < 3; i++) {
    nowMs += 300_000;
    await sweepReadiness(deps(true));
    const afterTick = await healTick(mainRoot, deps(true), facts);
    assert.equal(afterTick.processed, 0);
  }
  assert.equal(failures(mainRoot).filter(r => r.line === EXPECTED_LINE).length, 1);
  const promotedAfter: string[] = [];
  promoteRepeatFailures(mainRoot, nowMs, (_, cell) => promotedAfter.push(cell.id));
  assert.deepEqual(promotedAfter, []);

  // E1: Repair disabled leaves the capability gap open and B-PREGATE/gate unavailable.
  const edgeRoot = join(root, 'edge');
  mkdirSync(edgeRoot, { recursive: true });
  let edgeReadiness: ReadinessRow | undefined;
  let edgeCapability: unknown;
  const edgeFacts = (): HostFact[] => [makeHostFact(edgeReadiness, edgeCapability)];
  const edgeDeps = (): SweepDeps => ({
    policy,
    done: null,
    hosts: edgeFacts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    inboxRoot: edgeRoot,
    ssh: async () => makeProbe(nowMs, false),
    apply: async () => false,
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      for (const { row } of rows) {
        edgeReadiness = row;
        edgeCapability = healMeasurements(row, edgeCapability);
      }
      return rows.length;
    },
  });
  await sweepReadiness(edgeDeps());
  const edgeTick = await healTick(edgeRoot, edgeDeps(), edgeFacts);
  assert.equal(edgeTick.resolved, 0);
  const edgeRow = failures(edgeRoot).find(r => r.line === EXPECTED_LINE);
  assert.equal(edgeRow?.closed, undefined);
  const edgeView = capabilityView(edgeFacts()[0]!, nowMs);
  assert.equal(edgeView.bundles.includes('B-PREGATE'), false);
  assert.equal(edgeView.roles.includes('gate'), false);

  return {
    standingCount: standing[0]!.count,
    resolved: healed.resolved,
    closedStatus: closed?.status,
    restoredBundles: view.bundles,
    restoredRoles: view.roles,
    edgeResolved: edgeTick.resolved,
    promotedAfterRuns: promotedAfter.length,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-657C4984EACA2DA388E3-813',
    title: 'Fixed gate host aws11 B-PREGATE capability gap deduplicates and clears when data_disk is restored and remeasured',
    async run(ctx) {
      try {
        const result = await proveFailStruct657C4984EACA2DA388E3_813(ctx.universeRoot);
        ctx.recorder.event('fail-struct-657c4984eaca2da388e3-813', result);
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure((error instanceof Error ? (error.stack ?? error.message) : String(error)).replace(/\s+/g, ' '));
      }
    },
  },
];
