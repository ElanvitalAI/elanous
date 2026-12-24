import assert from 'node:assert/strict';
import { failures, recordHealResult } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy, withDiskLine } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function proveDiskGap(root: string) {
  const policy = loadReadinessPolicy();
  const floor = policy.minFreeGb * 1048576;
  let time = Date.parse('2026-12-22T00:00:00Z');
  const hosts = ['fixed', 'spot', 'owned'].map((tier, i): HostFact => ({
    host: 'probe-' + i, roles: ['hand'], tags: ['role:hand', 'billing:' + tier],
    paid: tier !== 'owned', paidApproved: true, preemptible: tier === 'spot',
    hq: false, health: 'healthy', priority: 0, ncpu: null, note: null, source: 'ledger', state: 'active',
  }));
  recordWorldEvents(hosts.map(h => ({ event: 'world-actor' as const, at: new Date(time).toISOString(), by: 'GUARDIAN',
    actor: { id: `host:${h.host}`, kind: 'host' as const, mode: 'owner' as const, registered: true, host: h.host,
      meta: { roles: h.roles, tags: h.tags, paid: h.paid, paidApproved: h.paidApproved, preemptible: h.preemptible, health: h.health } } })), resourceLedgerPath(root));
  let measuredProof: string | undefined;
  const tick = async (targets: HostFact[], free = floor, scratch = true, timeout = false, login = true, observe = true) => {
    const now = new Date(++time);
    // each host is measured against the line of its own class
    const line = (host: string) => withDiskLine(policy, hosts.find(h => h.host === host)!).minFreeGb * 1048576;
    const ssh = async (host: string): Promise<SshResult> => ({
      status: timeout ? null : 0, startMs: time, endMs: time, stderr: '', stdout: timeout ? '' :
        Object.entries({ epoch: time / 1000, os: 'Linux', arch: 'aarch64', bun: '1', node: 'v99.0.0',
          git: 'git', tailnet: 'ok', repo: '/work', origin_url: 'https://example.invalid/repo.git', head_epoch: time / 1000,
          modules: '/work', native: 'ok', pty_spawn: 'ok', work_tree: 'true',
          git_name: 'Test', git_email: 'test@example.invalid', remote_peer: 'ok', brain_login: login ? 'ok' : 'missing',
          disk_free_kb: line(host), root_free_kb: line(host) + free - floor, root_scratch: scratch ? 'ok' : 'failed',
          data_disk: host === 'probe-0' ? 'ok' : 'missing',
          mem_total_kb: policy.minTotalGb * 1048576,
        }).map(([k, v]) => k + '=' + v).join('\n'),
    });
    const result = await sweepReadiness({ hosts: targets, policy, done: null, now: () => now, inboxRoot: observe ? root : undefined, ssh,
      writeRows: rows => liveWriteRows(rows, resourceLedgerPath(root), now) });
    const ready = result.results.find(r => r.outcome === 'ready' && !r.failed.length);
    measuredProof = ready ? `host ready ${ready.host} ${ready.measuredAt}` : undefined;
    return result.results.map(r => r.capabilityGaps!.after.filter(g => g.bundle === 'B-FLEET').map(g => g.missing));
  };
  const incidents = () => failures(root).filter(r => r.by === 'HEAL' && r.ref === 'fleet-capacity' && r.line.includes('/B-FLEET:'));
  const spotTarget = hosts.slice(1, 2);
  const healthy = await tick(hosts);
  // HEAL accepts the fixed host's dedicated data disk even without root scratch.
  assert.deepEqual(await tick(hosts.slice(0, 1), floor, false), [[]]);
  assert.deepEqual(await tick(spotTarget, floor, false), [[]]);
  const low = await tick(spotTarget, floor - 1);
  await tick(spotTarget, floor - 1);
  const repeated = incidents().map(r => r.count);
  assert.deepEqual({ healthy, low, repeated }, { healthy: [[], [], []], low: [[['data_disk']]], repeated: [1] });
  assert.deepEqual(await tick([]), []);
  // Repair starts from this inbox snapshot and obtains a real successful measurement.
  const repair = incidents()[0]!;
  await tick(spotTarget, floor, true, false, true, false);
  const oldProof = measuredProof;
  assert.ok(oldProof, 'repair produced a successful probe before the next observation');
  await tick(spotTarget, floor, true, true);
  const changed = incidents()[0]!;
  assert.ok((changed.observationRevision ?? 0) > (repair.observationRevision ?? 0));
  assert.equal(recordHealResult(root, repair.id, ++time, oldProof, 'measured recovery', repair.count,
    repair.observationRevision ?? 0), false, 'new gap evidence must reject the in-flight success');
  assert.equal(incidents()[0]?.proof, undefined);
  assert.match(incidents()[0]!.error!, /fresh verification required/);
  // Every new observation fences an in-flight repair, including repeated evidence and A -> B -> A.
  await tick(spotTarget, floor, true, true);
  assert.equal(incidents()[0]?.observationRevision, (changed.observationRevision ?? 0) + 1);
  await tick(spotTarget, floor - 1);
  assert.equal(incidents()[0]?.evidence, repair.evidence);
  assert.equal(recordHealResult(root, repair.id, ++time, oldProof, 'old evidence returned', repair.count,
    repair.observationRevision ?? 0), false, 'returning to the old evidence cannot revive an old proof');
  await tick(spotTarget, floor, true, true);
  assert.ok(JSON.parse(incidents()[0]!.evidence!).missing.includes('base'), 'timeout refreshes the open evidence');
  assert.equal(incidents()[0]?.closed, undefined);
  assert.equal(incidents()[0]?.count, 1);
  assert.deepEqual(await tick(spotTarget), [[]]);
  assert.equal(incidents()[0]?.status, 'closed');
  const partial = await tick(hosts.slice(1, 2), floor, true, false, false);
  assert.equal(partial[0]?.[0]?.length, 1);
  assert.ok(!partial[0]![0]!.includes('data_disk'));
  await tick(spotTarget, floor - 1);
  const history = incidents().filter(r => r.line.includes(spotTarget[0]!.host + '/B-FLEET'));
  assert.equal(history.length, 2);
  assert.equal(history.filter(r => r.closed === undefined && r.count === 1).length, 1);
  await tick(spotTarget, floor, true, true);
  const fresh = incidents().find(r => r.closed === undefined && r.line.includes(spotTarget[0]!.host + '/B-FLEET'))!;
  assert.ok((fresh.observationRevision ?? 0) > 0);
  await tick(spotTarget, floor, true, false, true, false);
  assert.ok(measuredProof);
  assert.equal(recordHealResult(root, fresh.id, ++time, measuredProof, 'fresh recovery', fresh.count,
    fresh.observationRevision ?? 0), true, 'a current revision still accepts measured success');
  assert.equal(incidents().find(r => r.id === fresh.id)?.status, 'closed');
  return { healthy, low, repeated, episodes: history.length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-4B54396207C5F3197262-1136-PROOF', title: 'Measure single-volume scratch and count each open HEAL incident once',
  async run({ universeRoot, recorder }) {
    try { recorder.event('disk-gap', await proveDiskGap(universeRoot)); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
