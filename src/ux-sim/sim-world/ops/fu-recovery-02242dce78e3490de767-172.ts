import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { failures, recordHealResult, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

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
    recorder.event('lease-handoff', { host: row.ref, to: row.handoffTo, observations: row.count });
    return { ok: true };
  },
}];
