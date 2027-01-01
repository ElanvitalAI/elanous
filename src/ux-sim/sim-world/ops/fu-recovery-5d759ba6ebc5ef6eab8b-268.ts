import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness } from '../../../kit/host-readiness/live.js';
import { liveApply } from '../../../kit/host-readiness/normalize.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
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

    // Promised result: owner-host renewal clears the invalid mirror on fixed-worker and closes its failure row while relay auth stays ok.
    let fixedRenewed = false;
    const pushed: string[] = [];
    const policy = loadReadinessPolicy();
    const ledger = resourceLedgerPath(inboxRoot);
    const epochSec = Math.floor(Date.parse('2026-12-23T00:01:00Z') / 1000);
    recordWorldEvents([
      { event: 'world-actor', by: 'GUARDIAN', at: '2026-12-23T00:01:00.000Z', actor: { id: 'host:relay-worker', kind: 'host', host: 'relay-worker', registered: true, declaredState: 'live', mode: 'owner', meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:spot', 'role:hand'], roles: ['hand'], paid: true, paidApproved: true } } },
      { event: 'world-actor', by: 'GUARDIAN', at: '2026-12-23T00:01:00.000Z', actor: { id: 'host:fixed-worker', kind: 'host', host: 'fixed-worker', registered: true, declaredState: 'live', mode: 'owner', meta: { registryState: 'active', registryHealth: 'ready', tags: ['billing:fixed', 'role:hand'], roles: ['hand'], paid: true, paidApproved: true } } },
    ], ledger);
    const ssh = async (host: string) => ({
      status: 0, startMs: epochSec * 1000, endMs: epochSec * 1000, stderr: '',
      stdout: [
        'os=Linux', `epoch=${epochSec}`, 'tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0',
        'mirror_clean=ok', 'source_managed=ok', 'source_whole=ok', 'history_whole=ok', 'repo=/r', `head_epoch=${epochSec}`,
        'modules=/r', 'native=ok', 'pty_spawn=ok', 'disk_free_kb=209715200', 'root_free_kb=314572800', 'mem_total_kb=33554432',
        'work_tree=true', 'origin_url=https://example.invalid/repo.git', 'git_name=Worker', 'git_email=worker@example.invalid',
        'gate_runtime=ok', `brain_mirror=${host === 'fixed-worker' && fixedRenewed ? 'ready' : 'invalid'}`, 'brain_auth=ok',
      ].join('\n') + '\n',
    });
    const repaired = await sweepReadiness({
      policy, done: null, hosts: [base, fixed], inboxRoot, tipEpoch: epochSec,
      now: () => new Date('2026-12-23T00:01:00Z'), writeRows: rows => liveWriteRows(rows, ledger, new Date('2026-12-23T00:01:00Z')), ssh,
      apply: liveApply(policy, ssh, ctx.universeRoot, undefined, (host) => {
        pushed.push(host);
        if (host === 'fixed-worker') fixedRenewed = true;
        return { rc: 0 };
      }),
    });
    const repairedRelay = repaired.results.find(r => r.host === 'relay-worker');
    const repairedFixed = repaired.results.find(r => r.host === 'fixed-worker');
    assert.deepEqual(pushed, ['fixed-worker']);
    assert.equal(repairedRelay?.brainAuth, 'ok');
    assert.equal(repairedRelay?.mirrorFailure, undefined);
    assert.equal(repairedFixed?.mirrorFailure, undefined);
    assert.equal(repairedFixed?.brainAuth, 'ok');
    assert.ok(repairedFixed?.passed?.includes('codex_mirror'));
    assert.ok(repairedFixed?.actions?.includes('brain-auth:applied'));
    assert.deepEqual(failures(inboxRoot).filter(f => f.closed === undefined && f.line === 'Codex CLI mirror invalid. Renew on the owner host.'), []);

    ctx.recorder.event('readiness', { relay: relay?.brainAuth, fixed: permanent?.mirrorFailure, repairedFixed: repairedFixed?.brainAuth });
    return { ok: true };
  },
}];
