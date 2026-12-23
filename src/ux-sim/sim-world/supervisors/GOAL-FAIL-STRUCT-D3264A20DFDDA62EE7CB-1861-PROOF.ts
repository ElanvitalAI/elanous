import assert from 'node:assert/strict';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

/** The D3264A20 cell: msb1/B-PREGATE stayed open while gate_runtime, base and data_disk
 *  flickered across sweeps. Each sweep used observe mode, but a changed-then-returned
 *  evidence blob used to count as a new occurrence and opened FAIL-STRUCT at x4. */
export async function provePregateGapStaysOne(root: string) {
  const policy = loadReadinessPolicy();
  const floor = policy.minFreeGb * 1048576;
  let time = Date.parse('2026-12-22T12:00:00Z');
  const host: HostFact = {
    host: 'msb1', roles: ['gate'], tags: ['role:gate', 'billing:spot'],
    paid: true, paidApproved: true, preemptible: true, hq: false, health: 'healthy',
    priority: 0, ncpu: null, note: null, source: 'ledger', state: 'active',
  };
  let gate: 'ok' | 'missing' = 'missing';
  let disk: 'ok' | 'missing' = 'missing';
  const tick = async () => {
    const now = new Date(++time);
    const ssh = async (): Promise<SshResult> => ({
      status: 0, startMs: time, endMs: time, stderr: '',
      stdout: Object.entries({
        epoch: time / 1000, os: 'Linux', arch: 'aarch64', bun: '1.3.4', node: 'v25.8.2',
        git: 'git version 2.43.0', tailnet: 'ok', repo: '/synthetic/work', modules: '/synthetic/work',
        native: 'ok', disk_free_kb: String(floor), root_free_kb: String(floor), mem_total_kb: String(policy.minTotalGb * 1048576),
        gate_runtime: gate, gate_mirror: 'ok', pty_spawn: 'ok', data_disk: disk,
        work_tree: 'true', git_name: 'Synthetic', git_email: 'synthetic@example.invalid',
      }).map(([k, v]) => `${k}=${v}`).join('\n'),
    });
    const result = await sweepReadiness({
      hosts: [host], policy, done: null, now: () => now, inboxRoot: root, ssh,
      apply: async () => false,
      writeRows: rows => liveWriteRows(rows, resourceLedgerPath(root), now),
    });
    return result.results[0]?.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE');
  };
  const rows = () => failures(root).filter(r => r.by === 'HEAL' && r.line.includes('msb1/B-PREGATE'));
  const shapes = ['gate_runtime', 'base,data_disk,gate_runtime', 'gate_runtime'] as const;
  const seen: string[] = [];
  for (const shape of shapes) {
    gate = shape.includes('gate_runtime') ? 'missing' : 'ok';
    disk = shape.includes('data_disk') ? 'missing' : 'ok';
    const gap = await tick();
    seen.push(gap?.missing.slice().sort().join(',') ?? '');
  }
  const open = rows().filter(r => r.closed === undefined);
  assert.equal(open.length, 1, 'each sweep opened another B-PREGATE incident');
  assert.equal(open[0]!.count, 1, 'remeasurement counted as a new occurrence');
  assert.ok((open[0]!.observationRevision ?? 0) >= 2, 'changed evidence did not refresh the open row');
  assert.deepEqual(seen[0], 'gate_runtime');
  assert.ok(seen[1]?.includes('gate_runtime') && seen[1]?.includes('data_disk'));
  assert.equal(seen[2], 'gate_runtime');
  const raised: string[] = [];
  promoteRepeatFailures(root, ++time, (_version, cell) => { raised.push(cell.id); });
  assert.deepEqual(raised, [], 'an observed gap that never recurred became a structural cell');
  return { count: open[0]!.count, revision: open[0]!.observationRevision ?? 0, seen };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-D3264A20DFDDA62EE7CB-1861-PROOF',
  title: 'A B-PREGATE capability gap stays one incident across remeasurement',
  async run({ universeRoot, recorder }) {
    try {
      const observed = await provePregateGapStaysOne(universeRoot);
      recorder.event('pregate-gap-one', observed);
      return { ok: true };
    } catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
