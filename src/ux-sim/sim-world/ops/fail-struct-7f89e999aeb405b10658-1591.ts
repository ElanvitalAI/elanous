// FAIL-STRUCT-7F89E999AEB405B10658-1591 — Fixed gate host restores B-PREGATE capability gap on remeasurement without repeat failure
import assert from 'node:assert/strict';
import { failures } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { recordWorldEvents, readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'FAIL-STRUCT-7F89E999AEB405B10658-1591';
const HOST = 'fixed-aws-12221118-03350428';
const EXPECTED_LINE = `Capability gap ${HOST}/B-PREGATE: restore granted abilities and remeasure.`;

export async function proveFixedBpregateRestore(root: string) {
  let nowMs = Date.parse('2026-12-22T02:18:00.000Z');
  const now = () => new Date(nowMs);
  const ledger = resourceLedgerPath(root);
  const policy = loadReadinessPolicy();

  const baseHost: HostFact = {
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
    ncpu: 16,
    note: null,
    source: 'ledger',
    state: 'active',
  };

  recordWorldEvents([{
    event: 'world-actor',
    at: now().toISOString(),
    by: 'sim:test',
    actor: {
      id: `host:${HOST}`,
      kind: 'host',
      mode: 'owner',
      host: HOST,
      meta: {
        roles: ['gate'],
        tags: ['role:gate', 'billing:fixed'],
        paid: true,
        paidApproved: true,
        preemptible: false,
        registryHealth: 'ready',
        registryState: 'active',
      },
    },
  }], ledger);

  let dataDiskOk = false;
  const written: string[] = [];
  const probe = (): SshResult => ({
    status: 0,
    stderr: '',
    startMs: nowMs,
    endMs: nowMs,
    stdout: Object.entries({
      os: 'Linux',
      arch: 'x86_64',
      bun: '1.3.4',
      node: 'v25.8.2',
      git: 'git version 2.43.0',
      tailnet: 'ok',
      repo: '/synthetic/work',
      modules: '/synthetic/work',
      native: 'ok',
      root_free_kb: '209715200',
      disk_free_kb: '209715200',
      mem_total_kb: '67108864',
      epoch: String(nowMs / 1000),
      gate_runtime: 'ok',
      gate_mirror: 'ok',
      pty_spawn: 'ok',
      root_scratch: 'failed',
      data_disk: dataDiskOk ? 'ok' : 'missing',
      work_tree: 'true',
      git_name: 'worker',
      git_email: 'worker@example.invalid',
      unheld: 'ok',
      tailnet_name: 'ok',
    }).map(([k, v]) => `${k}=${v}`).join('\n'),
  });

  const runSweep = () => sweepReadiness({
    hosts: [baseHost],
    policy,
    done: null,
    now,
    inboxRoot: root,
    ssh: async () => probe(),
    writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => {
      written.push(...rows.map(r => r.host));
      return liveWriteRows(rows, ledger, now());
    },
  });

  // 1. Original failure condition: fixed gate host lacks data_disk, opening B-PREGATE gap.
  const first = await runSweep();
  assert.deepEqual(first.writeFailed, [], `writeFailed=${JSON.stringify(first.writeFailed)}`);
  const firstResult = first.results[0]!;
  assert.equal(firstResult.capabilityGaps?.after.length, 1, `expected 1 gap on first sweep, got ${JSON.stringify(firstResult.capabilityGaps)}`);
  const gap = firstResult.capabilityGaps!.after[0]!;
  assert.equal(gap.host, HOST, `gap.host=${gap.host}`);
  assert.equal(gap.tier, 'fixed', `gap.tier=${gap.tier}`);
  assert.equal(gap.bundle, 'B-PREGATE', `gap.bundle=${gap.bundle}`);
  assert.deepEqual(gap.grants, ['gate'], `gap.grants=${JSON.stringify(gap.grants)}`);
  assert.deepEqual(gap.missing, ['data_disk'], `gap.missing=${JSON.stringify(gap.missing)}`);
  assert.equal(gap.recipes.some(r => r.id === 'runtime' && r.checks.includes('data_disk')), true, `gap.recipes=${JSON.stringify(gap.recipes)}`);

  const openRows = failures(root).filter(r => r.line === EXPECTED_LINE);
  assert.equal(openRows.length, 1, `openRows.length=${openRows.length}`);
  assert.equal(openRows[0]!.status, 'new', `openRows[0].status=${openRows[0]!.status}`);
  assert.equal(openRows[0]!.count, 1, `openRows[0].count=${openRows[0]!.count}`);

  // 2. Restore data_disk and remeasure: B-PREGATE is recognized and failure is closed.
  dataDiskOk = true;
  nowMs += 5 * 60_000;
  const restored = await runSweep();
  assert.deepEqual(restored.writeFailed, [], `writeFailed=${JSON.stringify(restored.writeFailed)}`);
  assert.equal(restored.results[0]!.capabilityGaps?.after.length, 0, `restored gaps=${JSON.stringify(restored.results[0]!.capabilityGaps?.after)}`);
  assert.equal(written.length, 2, `written.length=${written.length}`);

  const afterRestoreRows = failures(root).filter(r => r.line === EXPECTED_LINE);
  assert.equal(afterRestoreRows.length, 1, `afterRestoreRows.length=${afterRestoreRows.length}`);
  assert.equal(afterRestoreRows[0]!.status, 'closed', `afterRestoreRows[0].status=${afterRestoreRows[0]!.status}`);
  assert.match(afterRestoreRows[0]!.proof ?? '', new RegExp(`^host ready ${HOST}/B-PREGATE measured `));

  const actor = foldWorld(readResourceLedger(ledger), now()).actors.find(a => a.host === HOST);
  assert.ok(actor, 'actor missing from ledger');
  const view = capabilityView({
    ...baseHost,
    readiness: actor.meta.readiness as ReadinessRow,
    capability: actor.meta.capability,
  }, nowMs);
  assert.equal(view.bundles.includes('B-PREGATE'), true, `view.bundles=${JSON.stringify(view.bundles)}`);
  assert.equal(view.roles.includes('gate'), true, `view.roles=${JSON.stringify(view.roles)}`);
  assert.equal(view.capabilities.includes('data_disk'), true, `view.capabilities=${JSON.stringify(view.capabilities)}`);

  // 3. Repeated runs no longer produce capability-gap failures.
  for (let i = 0; i < 5; i++) {
    nowMs += 5 * 60_000;
    const repeat = await runSweep();
    assert.equal(repeat.results[0]!.capabilityGaps?.after.length, 0, `repeat ${i} gaps=${JSON.stringify(repeat.results[0]!.capabilityGaps?.after)}`);
  }
  const finalRows = failures(root).filter(r => r.line === EXPECTED_LINE);
  assert.equal(finalRows.length, 1, `finalRows.length=${finalRows.length}`);
  assert.equal(finalRows[0]!.status, 'closed', `finalRows[0].status=${finalRows[0]!.status}`);
  assert.equal(finalRows[0]!.count, 1, `finalRows[0].count=${finalRows[0]!.count}`);

  return { host: HOST, sweeps: 7, written: written.length, closedCount: finalRows.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: 'Fixed gate host restores B-PREGATE capability gap on remeasurement without repeat failure',
    async run(ctx) {
      try {
        const result = await proveFixedBpregateRestore(ctx.universeRoot);
        ctx.recorder.event('fail-struct-7f89e999aeb405b10658-1591.proof', result);
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: result.sweeps });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
