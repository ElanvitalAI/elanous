// FAIL-STRUCT-08270F5211F5981822B0-802 — Capability gap handoff deduplicates standing gaps and HEAL resolves host/bundle intake
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, promoteRepeatFailures, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { sweepReadiness, type SshResult, type SweepDeps } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOST = 'spot-aws-12211508-a420c34b';
const EXPECTED_LINE = `Capability gap ${HOST}/B-PREGATE: restore granted abilities and remeasure.`;

function makeHostFact(readiness?: ReadinessRow, capability?: unknown, host = HOST): HostFact {
  return {
    host,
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

function makeProbe(nowMs: number, state: { gateRuntime: boolean; dataDisk: boolean }): SshResult {
  return {
    status: 0,
    stderr: '',
    startMs: nowMs,
    endMs: nowMs,
    stdout: Object.entries({
      os: 'Linux',
      arch: 'aarch64',
      bun: '1.3.4',
      node: 'v25.8.2',
      git: 'git version 2.43.0',
      tailnet: 'ok',
      repo: '/synthetic/work',
      modules: '/synthetic/work',
      native: 'ok',
      disk_free_kb: '209715200',
      root_free_kb: '209715200',
      mem_total_kb: '33554432',
      epoch: String(nowMs / 1000),
      gate_runtime: state.gateRuntime ? 'ok' : 'missing',
      gate_mirror: 'ok',
      gate_mirror_main: '0123456789abcdef0123456789abcdef01234567',
      gate_mirror_main_epoch: String(nowMs / 1000),
      gate_mirror_now: String(nowMs / 1000),
      pty_spawn: 'ok',
      data_disk: state.dataDisk ? 'ok' : 'missing',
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

export async function proveFailStruct08270F5211F5981822B0_802(root: string, options: { repairEnabled?: boolean } = {}) {
  let nowMs = Date.parse('2026-12-22T08:00:00Z');
  const policy = loadReadinessPolicy();
  const contract = loadReadinessContract();
  const role = { hqVersion: null, maxPatchLag: contract.maxPatchLag, mirrorMaxMainAgeS: contract.mirrorMaxMainAgeS };

  // 1. Standing unresolved gap across repeated sweeps must not inflate count or promote FAIL-STRUCT.
  const mainRoot = join(root, 'main');
  mkdirSync(mainRoot, { recursive: true });
  const state = { gateRuntime: false, dataDisk: false };
  let currentReadiness: ReadinessRow | undefined;
  let currentCapability: unknown;
  const facts = (): HostFact[] => [makeHostFact(currentReadiness, currentCapability)];

  const deps = (canRepair: boolean): SweepDeps => ({
    policy,
    role,
    done: null,
    hosts: facts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    inboxRoot: mainRoot,
    ssh: async () => makeProbe(nowMs, state),
    apply: async () => {
      if (!canRepair) return false;
      state.gateRuntime = true;
      state.dataDisk = true;
      return true;
    },
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      for (const { row } of rows) {
        currentReadiness = row;
        currentCapability = healMeasurements(row, currentCapability);
      }
      return rows.length;
    },
  });

  for (let i = 0; i < 4; i++) {
    nowMs += 300_000;
    const rep = await sweepReadiness(deps(false));
    assert.deepEqual(rep.writeFailed, []);
  }
  const standing = failures(mainRoot).filter(r => r.line === EXPECTED_LINE);
  assert.equal(standing.length, 1);
  assert.equal(standing[0]!.count, 1, 'repeated sweeps of the same open capability gap must not inflate count');
  const promoted: string[] = [];
  promoteRepeatFailures(mainRoot, nowMs, (_, cell) => promoted.push(cell.id));
  assert.deepEqual(promoted, []);

  // 2. HEAL resolves the fleet-capacity capability gap by matching the host in the gap row and remeasuring.
  nowMs += 60_000;
  const openCount = failures(mainRoot).filter(r => r.closed === undefined).length;
  const healed = await healTick(mainRoot, deps(options.repairEnabled !== false), facts);
  assert.equal(healed.resolved, openCount, 'E1: HEAL must resolve the observed capability gap');
  const closed = failures(mainRoot).find(r => r.id === standing[0]!.id);
  assert.equal(closed?.status, 'closed');
  assert.match(closed?.proof ?? '', new RegExp(`^host ready ${HOST}/B-PREGATE measured `));
  const caps = currentCapability as Record<string, { ok: boolean }> | undefined;
  assert.equal(caps?.gate_runtime?.ok, true);
  assert.equal(caps?.data_disk?.ok, true);

  // 3. Repeated runs after the fix must not reopen or recur.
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

  // 4. Edge case (repair disabled): HEAL must leave the gap open and record the real probe failure, not "No eligible world host".
  const edgeRoot = join(root, 'edge');
  mkdirSync(edgeRoot, { recursive: true });
  const edgeState = { gateRuntime: false, dataDisk: false };
  let edgeReadiness: ReadinessRow | undefined;
  let edgeCapability: unknown;
  const edgeFacts = (): HostFact[] => [makeHostFact(edgeReadiness, edgeCapability)];
  const edgeDeps = (): SweepDeps => ({
    policy,
    role,
    done: null,
    hosts: edgeFacts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    inboxRoot: edgeRoot,
    ssh: async () => makeProbe(nowMs, edgeState),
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
  const actionLog = readFileSync(join(edgeRoot, 'loop-agents/heal/heal-actions.jsonl'), 'utf8');
  assert.doesNotMatch(actionLog, /No eligible world host/);

  // 5. Two hosts with shared fleet-capacity ref: when only one host recovers, ready_return_ratio must be 0.5 (not 1).
  const multiRoot = join(root, 'multi');
  mkdirSync(multiRoot, { recursive: true });
  const hostB = `${HOST}-b`;
  const multiState = new Map<string, { gateRuntime: boolean; dataDisk: boolean }>([
    [HOST, { gateRuntime: false, dataDisk: false }],
    [hostB, { gateRuntime: false, dataDisk: false }],
  ]);
  const multiReadiness = new Map<string, ReadinessRow>();
  const multiCapability = new Map<string, unknown>();
  const multiFacts = (): HostFact[] => [
    makeHostFact(multiReadiness.get(HOST), multiCapability.get(HOST), HOST),
    makeHostFact(multiReadiness.get(hostB), multiCapability.get(hostB), hostB),
  ];
  const multiDeps = (canRepair: boolean): SweepDeps => ({
    policy,
    role,
    done: null,
    hosts: multiFacts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    inboxRoot: multiRoot,
    ssh: async (host: string) => makeProbe(nowMs, multiState.get(host)!),
    apply: async (_action: string, h: HostFact) => {
      if (!canRepair || h.host !== HOST) return false;
      multiState.set(h.host, { gateRuntime: true, dataDisk: true });
      return true;
    },
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      for (const { host, row } of rows) {
        multiReadiness.set(host, row);
        multiCapability.set(host, healMeasurements(row, multiCapability.get(host)));
      }
      return rows.length;
    },
  });
  await sweepReadiness(multiDeps(false));
  const multiOpen = failures(multiRoot).filter(r => r.ref === 'fleet-capacity' && r.closed === undefined);
  assert.equal(multiOpen.length, 2);
  nowMs += 60_000;
  const multiTick = await healTick(multiRoot, multiDeps(true), multiFacts);
  assert.equal(multiTick.resolved, 1);
  assert.ok('cap_gap_resolve_ratio' in multiTick && 'ready_return_ratio' in multiTick);
  assert.equal(multiTick.cap_gap_resolve_ratio, 0.5);
  assert.equal(multiTick.ready_return_ratio, 0.5, 'ready_return_ratio must aggregate by target host, not shared fleet-capacity ref');

  // 6. Paused repair + identical gap re-observation: count stays 1, observationRevision advances, and stale recordHealResult does not close.
  const pauseRoot = join(root, 'paused-repair');
  mkdirSync(pauseRoot, { recursive: true });
  const pauseState = { gateRuntime: false, dataDisk: false };
  let pauseReadiness: ReadinessRow | undefined;
  let pauseCapability: unknown;
  const pauseFacts = (): HostFact[] => [makeHostFact(pauseReadiness, pauseCapability)];
  const pauseDeps = (canRepair: boolean, withInbox = true): SweepDeps => ({
    policy,
    role,
    done: null,
    hosts: pauseFacts(),
    now: () => new Date(nowMs),
    tipEpoch: null,
    ...(withInbox ? { inboxRoot: pauseRoot } : {}),
    ssh: async () => makeProbe(nowMs, pauseState),
    apply: async () => {
      if (!canRepair) return false;
      pauseState.gateRuntime = true;
      pauseState.dataDisk = true;
      return true;
    },
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      for (const { row } of rows) {
        pauseReadiness = row;
        pauseCapability = healMeasurements(row, pauseCapability);
      }
      return rows.length;
    },
  });
  nowMs += 60_000;
  await sweepReadiness(pauseDeps(false));
  const initialGap = failures(pauseRoot).find(r => r.line === EXPECTED_LINE);
  assert.ok(initialGap, 'initial standing gap must be recorded');
  const expectedCount = initialGap.count;
  const expectedRevision = initialGap.observationRevision ?? 0;

  // Repair starts from the captured snapshot and obtains a measured proof, then pauses before recording.
  nowMs += 60_000;
  const repairProbe = await sweepReadiness(pauseDeps(true, false));
  const staleProof = `host ready ${HOST}/B-PREGATE measured ${repairProbe.results[0]!.measuredAt}`;

  // While repair is paused, another sweep re-observes the exact same unresolved gap (simulated by resetting state back to missing).
  pauseState.gateRuntime = false;
  pauseState.dataDisk = false;
  nowMs += 60_000;
  await sweepReadiness(pauseDeps(false));
  const reobservedGap = failures(pauseRoot).find(r => r.id === initialGap.id);
  assert.equal(reobservedGap?.count, expectedCount, 're-observing the same open gap must not inflate count');
  assert.ok((reobservedGap?.observationRevision ?? 0) > expectedRevision,
    're-observing the same open gap must advance observationRevision');

  nowMs += 60_000;
  const staleAccepted = recordHealResult(
    pauseRoot,
    initialGap.id,
    nowMs,
    staleProof,
    'stale paused repair',
    expectedCount,
    expectedRevision,
  );
  assert.equal(staleAccepted, false, 'stale repair result must not close after identical gap re-observation');
  const stillOpen = failures(pauseRoot).find(r => r.id === initialGap.id);
  assert.equal(stillOpen?.closed, undefined);
  assert.match(stillOpen?.error ?? '', /Observation changed during repair/);

  // A subsequent healTick on the current revision repairs and closes the gap cleanly.
  nowMs += 60_000;
  const freshHeal = await healTick(pauseRoot, pauseDeps(true), pauseFacts);
  assert.equal(freshHeal.resolved, 1);
  assert.equal(failures(pauseRoot).find(r => r.id === initialGap.id)?.status, 'closed');

  return {
    standingCount: standing[0]!.count,
    resolved: healed.resolved,
    closedStatus: closed?.status,
    edgeResolved: edgeTick.resolved,
    promotedAfterRuns: promotedAfter.length,
    multiReadyReturnRatio: multiTick.ready_return_ratio,
    reobservedRevision: reobservedGap?.observationRevision,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-08270F5211F5981822B0-802',
    title: 'Capability gap handoff deduplicates standing gaps and HEAL resolves host/bundle intake',
    async run(ctx) {
      try {
        const result = await proveFailStruct08270F5211F5981822B0_802(ctx.universeRoot);
        ctx.recorder.event('fail-struct-08270f5211f5981822b0-802', result);
        return { ok: true };
      } catch (error) {
        return simWorldFailure((error instanceof Error ? (error.stack ?? error.message) : String(error)).replace(/\s+/g, ' '));
      }
    },
  },
];
