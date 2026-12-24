import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { inspect } from 'node:util';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures, recordHealResult, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const equal = (actual: unknown, expected: unknown, what: string) =>
  assert.deepEqual(actual, expected, `${what} is wrong: expected ${inspect(expected, { breakLength: Infinity })}, observed ${inspect(actual, { breakLength: Infinity })}.`);

function exerciseFleet(root: string) {
  const id = 'FU-RECOVERY-02242DCE78E3490DE767-172';
  const dir = join(root, 'fleet-test', 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T00:00:00Z');
  const goal: GoalRow = { id, title: id, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0',
    done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], goal: `Repair ${id}` };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
  const launches: Array<{ host: string; batch: string; ids: string[] }> = [];
  const reads: string[] = [];
  const pr = 50056, head = 'a'.repeat(40);
  const remotePr = { state: 'OPEN', isDraft: true, head, branch: 'fleet/recovery', title: id, labels: [], base: 'main' };
  const ports = {
    hosts: () => ['first-host', 'second-host'],
    batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
    accountPin: () => ({ account: null, why: 'test' }),
    launch: (host: string, batch: string, goals: readonly { id: string }[]) => {
      launches.push({ host, batch, ids: goals.map(g => g.id) }); return { ok: true, detail: 'launched' };
    },
    readBatch: (_host: string, batch: string) => {
      reads.push(batch);
      const first = batch === launches[0]?.batch;
      return JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: first ? 'failed' : 'done',
        summary: first ? 'git worktree add failed — error: cannot update ref' : `CHILD_RESULT ${id} pr=${pr} head=${head}` }] });
    },
    prView: (n: number) => n === pr ? remotePr : null,
  } as unknown as ConductorPorts;
  const d = { dir, now, runId: 'sc-584', policy: loadFleetConductorPolicy(), ports };
  equal(nodePlace(d).outcome, 'placed', 'first capsule placement');
  const first = launches[0]!;
  equal(first?.ids, [id], 'first capsule goal');
  nodeHarvest({ ...d, now: new Date(+now + 60_000) });
  equal(readLedger(d).goals[id]?.status, 'autopsy', 'failed first capsule harvest');
  nodeAutopsy({ ...d, now: new Date(+now + 60_000) });
  equal(readLedger(d).goals[id]?.status, 'verified', 'host failure requeue');
  const requeued = readLedger(d).goals[id];
  equal([requeued?.id, requeued?.infraRequeues, requeued?.attempts, requeued?.triedHosts],
    [id, 1, 0, [first.host]], 'E1 host-infrastructure requeue without spending a goal attempt');
  equal(nodePlace({ ...d, now: new Date(+now + 60_000) }).outcome, 'placed', 'replacement capsule placement');
  const second = launches[1];
  equal([second?.ids, second?.host === first.host, second?.batch === first.batch], [[id], false, false], 'fresh placement of the failed goal on another host');
  nodeHarvest({ ...d, now: new Date(+now + 120_000) });
  equal(reads, [first.batch, second?.batch], 'conductor reads both capsule results');
  equal([readLedger(d).goals[id]?.id, readLedger(d).goals[id]?.pr, ports.prView(pr)?.state], [id, pr, 'OPEN'], 'harvested goal and its open PR');
  const harvested = readLedger(d);
  equal([harvested.goals[id]?.status, harvested.goals[id]?.batch, harvested.goals[id]?.pr, harvested.pregates[String(pr)]?.state],
    ['done', second?.batch, pr, 'queued'], 'U1 harvested goal and its PR queued for pregate');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-02242DCE78E3490DE767-172',
  title: 'Route native Codex copy warnings to GUARDIAN for lease verification',
  async run({ universeRoot: root, recorder }) {
    const now = Date.now();
    const probe = () => sweepReadiness({
      inboxRoot: root, policy: loadReadinessPolicy(), done: null, now: () => new Date(now),
      hosts: [{ host: 'minih', roles: ['hand'], hq: false, paid: false, paidApproved: false,
        health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' }],
      writeRows: rows => rows.length,
      ssh: async () => ({ status: 0, startMs: now, endMs: now, stderr: '',
        stdout: 'brain_mirror=ready\nbrain_login=ok\nbrain_copy=present\n' }),
    });
    for (let i = 0; i < 2; i++) {
      const report = await probe();
      assert.equal(report.results[0]?.brainCopyWatch, true);
      await sweepFailures(root, now + i);
    }
    const warnings = failures(root).filter(r => r.line ===
      'WATCH: native Codex login present on worker. Verify lease before removing hand copy.');
    assert.equal(warnings.length, 1);
    const row = warnings[0]!;
    assert.equal(row.ref, 'minih');
    assert.equal(row.count, 2);
    equal(row.handoffTo, 'GUARDIAN', 'C1 native Codex warning handoff');
    assert.equal(row.handoffTo, 'GUARDIAN');
    assert.equal(row.handoffAttempt, 1);
    assert.equal(row.cell, undefined);
    const store = openMsgStore(join(root, 'msg/messages.db'));
    try {
      const mail = store.findByProvenanceKey('failure:' + row.id + ':handoff:1');
      assert.equal(mail?.to, 'GUARDIAN');
      assert.equal(mail?.from, 'HEAL');
    } finally { store.close(); }
    assert.equal(recordHealResult(root, row.id, now + 2, 'host ready minih', 'ready', 2), false);
    assert.equal(failures(root).find(r => r.id === row.id)?.status, 'routed');
    exerciseFleet(root);
    recorder.event('lease-handoff', { host: row.ref, to: row.handoffTo, observations: row.count });
    return { ok: true };
  },
}];
