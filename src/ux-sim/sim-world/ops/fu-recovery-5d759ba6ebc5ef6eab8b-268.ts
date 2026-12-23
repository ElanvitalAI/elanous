import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepReadiness } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-5D759BA6EBC5EF6EAB8B-268',
  title: 'Relay readiness ignores irrelevant Codex mirror failures',
  async run(ctx) {
    const inboxRoot = join(ctx.universeRoot, 'inbox');
    const base: HostFact = { host: 'relay-worker', roles: ['hand'], hq: false, paid: true, paidApproved: true, health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', state: 'active', tags: ['billing:spot'] };
    const fixed: HostFact = { ...base, host: 'fixed-worker', tags: ['billing:fixed'] };
    const report = await sweepReadiness({ policy: loadReadinessPolicy(), done: null, hosts: [base, fixed], inboxRoot,
      now: () => new Date('2026-12-23T00:00:00Z'), writeRows: rows => rows.length,
      ssh: async () => ({ status: 0, startMs: 0, endMs: 0, stderr: '', stdout: 'os=Linux\nbrain_mirror=invalid\nbrain_auth=ok\n' }) });
    const relay = report.results.find(r => r.host === 'relay-worker');
    const permanent = report.results.find(r => r.host === 'fixed-worker');
    assert.equal(relay?.brainAuth, 'ok');
    assert.equal(relay?.mirrorFailure, undefined);
    assert.equal(permanent?.brainAuth, 'missing');
    assert.equal(permanent?.mirrorFailure, 'invalid');
    assert.deepEqual(failures(inboxRoot).filter(f => f.line === 'Codex CLI mirror invalid. Renew on the owner host.').map(f => f.ref), ['fixed-worker']);
    ctx.recorder.event('readiness', { relay: relay?.brainAuth, fixed: permanent?.mirrorFailure });
    return { ok: true };
  },
}];
