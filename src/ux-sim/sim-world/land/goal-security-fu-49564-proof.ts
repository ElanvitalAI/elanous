// PR #49564 introduced readiness-triggered device login. Follow-up #51737 prevents
// a worker from creating a refresh-capable native Codex login instead of a mirror.
// This exercises that landed authorization repair, not a complete security audit.
import { strict as assert } from 'node:assert';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49564-PROOF',
  title: 'Worker readiness must not create a native Codex login',
  async run({ universeRoot }) {
    const now = Date.now();
    let calls = 0;
    const report = await sweepReadiness({
      inboxRoot: universeRoot, policy: loadReadinessPolicy(), done: null, now: () => new Date(now),
      hosts: ['fixture-worker', 'fixture-worker-two'].map(host => ({ host, state: 'active' as const,
        roles: ['hand'], tags: ['body:codex=needs-login'], hq: false, paid: true, paidApproved: true,
        health: 'healthy' as const, priority: 1, ncpu: null, note: null, source: 'ledger' as const })),
      writeRows: rows => rows.length,
      ssh: async () => ({ status: 0, startMs: now, endMs: now, stderr: '',
        stdout: 'brain_mirror=ready\nbrain_login=missing\nbrain_copy=present\n' }),
      authDoor: async () => { calls++; return { result: 'failed' }; },
    });
    assert.equal(calls, 0, 'Remote worker must not receive a native Codex login');
    assert.equal(report.results.length, 2);
    for (const result of report.results) {
      assert.equal(result.actions?.includes('brain_login:mirror-required'), true);
      assert.equal(result.passed?.includes('brain_login') ?? false, false);
    }
    let localCalls = 0;
    let restored = false;
    const local = await sweepReadiness({
      inboxRoot: universeRoot, policy: loadReadinessPolicy(), done: null, now: () => new Date(now),
      hosts: [{ host: 'local', state: 'active', roles: ['hand'], tags: ['body:codex=needs-login'],
        hq: false, paid: true, paidApproved: true, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger' }],
      writeRows: rows => rows.length,
      ssh: async () => ({ status: 0, startMs: now, endMs: now, stderr: '',
        stdout: `brain_mirror=ready\nbrain_login=${restored ? 'ok' : 'missing'}\nbrain_copy=present\n` }),
      authDoor: async () => { localCalls++; restored = true; return { result: 'signed-in' }; },
    });
    assert.equal(localCalls, 1, 'Local recovery remains available');
    assert.equal(local.results[0]?.passed?.includes('brain_login'), true);
    return { ok: true };
  },
}];
