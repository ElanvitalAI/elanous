import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { failures, recordHealResult, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SshPort } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { CODEX_LEASE_REMOTE_DIR } from '../../../secret/codex-cli-mirror.js';
import { secretLeaseStorePath } from '../../../secret/lease-store.js';
import type { SimWorldScenario } from '../types.js';

const equal = (actual: unknown, expected: unknown, what: string) =>
  assert.deepEqual(actual, expected, `${what} is wrong: expected ${inspect(expected, { breakLength: Infinity })}, observed ${inspect(actual, { breakLength: Infinity })}.`);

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
    equal([warnings.length, row.count, row.handoffTo, row.cell], [1, 2, 'GUARDIAN', undefined],
      'U1 replayed WATCH failure routes once to GUARDIAN without minting a new cell');

    const workerHome = join(root, 'worker-minih');
    const handCopyPath = join(workerHome, '.codex', 'auth.json');
    mkdirSync(join(workerHome, '.codex'), { recursive: true });
    writeFileSync(handCopyPath, JSON.stringify({ tokens: { refresh_token: 'native-hand-copy' } }));
    const stateRoot = join(root, 'lease-state');
    mkdirSync(stateRoot, { recursive: true });
    writeFileSync(secretLeaseStorePath(stateRoot), JSON.stringify({
      version: 1,
      leases: [{
        leaseId: 'lease-unverified', kind: 'oauth', provider: 'codex', account: 'default',
        target: { kind: 'host', host: 'minih', remoteDir: CODEX_LEASE_REMOTE_DIR },
        owner: 'hq', issuedAt: now - 10_000, expiresAt: now + 3_600_000, revokedAt: now - 1_000,
      }],
    }));
    const policy = loadReadinessPolicy();
    const workerHost: HostFact = {
      host: 'minih', roles: ['hand'], tags: ['role:hand', 'billing:fixed'], hq: false, paid: false, paidApproved: false,
      health: 'healthy', state: 'active', priority: 1, ncpu: null, note: null, source: 'ledger',
    };
    const workerSsh: SshPort = async (_host, script, timeoutMs) => {
      const startMs = Date.now();
      if (script.includes('brain_copy')) {
        return {
          status: 0, startMs, endMs: startMs, stderr: '',
          stdout: 'tailnet=ok\ntailnet_name=minih\nbrain_mirror=ready\nbrain_login=ok\nbrain_copy=present\nbrain_auth=ok\n',
        };
      }
      const r = spawnSync('sh', ['-c', script], {
        env: { ...process.env, HOME: workerHome, SHELL: '/bin/sh' },
        timeout: timeoutMs, encoding: 'utf8',
      });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', startMs, endMs: Date.now() };
    };
    const apply = liveApply(policy, workerSsh, root, stateRoot);
    const retention = await sweepReadiness({
      inboxRoot: root, policy, done: null, now: () => new Date(now + 3),
      hosts: [workerHost], writeRows: rows => rows.length, ssh: workerSsh, apply,
    });
    const retentionResult = retention.results[0];
    equal([retentionResult?.brainCopyWatch, retentionResult?.brainLease, existsSync(handCopyPath)],
      [true, 'unverified', true],
      'E1 native Codex login and hand copy remain present before lease verification');
    equal(await apply('brain-copy-cleanup', workerHost, []), false,
      'E1 brain-copy-cleanup refuses to remove hand copy before lease verification');
    equal(existsSync(handCopyPath), true,
      'E1 worker hand copy file remains present after unverified cleanup attempt');

    recorder.event('lease-handoff', { host: row.ref, to: row.handoffTo, observations: row.count, handCopyKept: existsSync(handCopyPath) });
    return { ok: true };
  },
}];
