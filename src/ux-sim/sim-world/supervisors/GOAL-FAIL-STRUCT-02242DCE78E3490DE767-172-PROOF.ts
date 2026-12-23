import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures, recordHealResult, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FAIL-STRUCT-02242DCE78E3490DE767-172-PROOF';
const line = 'WATCH: native Codex login present on worker. Verify lease before removing hand copy.';

// Cell FAIL-STRUCT-02242DCE78E3490DE767-172: the repeated failure is the native Codex login warning
// on a worker. The repair routes it to GUARDIAN for lease verification instead of letting it mint
// repeat rows and new P0 cells. This proof replays the failure: two observations keep one row, one
// GUARDIAN handoff mail, no new cell, and a stale heal proof stays refused. With the GUARDIAN
// routing disabled the assertions below go red (contract edge E1, pinned).
export async function proveBinding(root: string) {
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
  const warnings = failures(root).filter(r => r.line === line);
  assert.equal(warnings.length, 1, 'repeat observations keep one row');
  const row = warnings[0]!;
  assert.equal(row.ref, 'minih');
  assert.equal(row.count, 2);
  assert.equal(row.handoffTo, 'GUARDIAN', 'the warning is routed for lease verification');
  assert.equal(row.handoffAttempt, 1);
  assert.equal(row.cell, undefined, 'a routed warning never mints a new cell');
  const store = openMsgStore(join(root, 'msg/messages.db'));
  try {
    const mail = store.findByProvenanceKey('failure:' + row.id + ':handoff:1');
    assert.equal(mail?.to, 'GUARDIAN');
    assert.equal(mail?.from, 'HEAL');
  } finally { store.close(); }
  assert.equal(recordHealResult(root, row.id, now + 2, 'host ready minih', 'ready', 2), false,
    'a heal proof from before the routing stays refused');
  assert.equal(failures(root).find(r => r.id === row.id)?.status, 'routed');
  return { host: row.ref, to: row.handoffTo, observations: row.count };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Native Codex login warnings route once to GUARDIAN and never mint a cell',
  async run({ universeRoot, recorder }) {
    try { recorder.event('lease-proof', await proveBinding(universeRoot)); return { ok: true }; }
    catch (error) { return { ok: false, diff: String(error) }; }
  },
}];
