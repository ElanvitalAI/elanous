// Partial evidence: relay readiness must not depend on an unused, broken mirror.
// The count-only inventory and its no-content-open evidence are not implemented by this scene.
import { strict as assert } from 'node:assert';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepHost } from '../../../kit/host-readiness/live.js';
import { repairs } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELAY-OLD-SIGNIN-COPIES-COUNTED-FU',
  title: 'Relay readiness keeps working when an unused mirror is broken',
  async run(ctx) {
    const relay: HostFact = { host: 'sim-relay', roles: ['hand'], hq: false, paid: true, paidApproved: true,
      health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', state: 'active', tags: ['billing:spot'] };
    const fixed: HostFact = { ...relay, host: 'sim-fixed', tags: ['billing:fixed'] };
    const policy = loadReadinessPolicy();
    const deps = { policy, done: null, hosts: [relay, fixed], now: () => new Date('2026-12-23T00:00:00Z'),
      writeRows: (rows: readonly unknown[]) => rows.length,
      ssh: async () => ({ status: 0, startMs: 0, endMs: 0, stderr: '',
        stdout: 'os=Linux\nbrain_mirror=invalid\nbrain_auth=ok\nbrain_copy=present\n' }) };
    const a = await sweepHost(deps, relay);
    const b = await sweepHost(deps, fixed);
    assert.equal(a.brainAuth, 'ok');
    assert.equal(a.mirrorFailure, undefined);
    assert.equal(a.brainCopyWatch, undefined);
    assert.equal(repairs(relay, a).includes('brain-copy-cleanup'), false);
    assert.equal(b.brainAuth, 'missing');
    assert.equal(b.mirrorFailure, 'invalid');
    ctx.recorder.event('relay-readiness-only', { relayAuth: a.brainAuth, fixedMirror: b.mirrorFailure, inventory: 'not implemented' });
    return { ok: true };
  },
}];
