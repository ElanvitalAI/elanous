import { hostRowOf } from '../../../resource-ledger/host-registry.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { emptyFakeState, fakeServiceCloud } from '../../../res-graphs/service-host-fake.js';
import { loadServicePolicy, reconcileServices, requestService, requestServiceStop, serviceNames } from '../../../res-graphs/service-host.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RES-SERVICE-HOST-REGISTRY',
  title: 'Active service registers its VM, failed stop preserves the registry row, and verified stop retires it',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = loadServicePolicy();
    const now = new Date();
    const name = 'registry-relay';
    const host = serviceNames(name, policy.gcp.project).instance;
    const ledgerPath = resourceLedgerPath(root);
    const read = () => readResourceLedger(ledgerPath);
    const row = () => hostRowOf(foldWorld(read(), now).actors, host);
    const cloud = fakeServiceCloud(emptyFakeState());
    const deps = { policy, cloud, ledgerPath, now: () => now, tailnetKey: () => 'synthetic-key' };

    const requested = requestService(root, policy, { name, dns: null, secrets: [], reason: 'synthetic relay', requester: 'OP' }, now);
    const before = row();
    const start = reconcileServices(root, deps)?.[0];
    const active = row();
    const eventsBeforeFailure = read().length;

    requestServiceStop(root, name, now);
    const failed = reconcileServices(root, { ...deps, cloud: { ...cloud, leftovers: () => [host] } })?.[0];
    const afterFailure = row();
    const eventsAfterFailure = read().length;
    const stop = reconcileServices(root, deps)?.[0];
    const retired = row();

    const observed = {
      requested: requested.ok, before: before?.state ?? null,
      start: start?.to, kind: active?.kind, role: active?.tags.includes('role:service'), active: active?.state,
      failed: failed?.to, failedStep: failed?.step, namedFailure: failed?.error?.startsWith('verify:'),
      unchanged: JSON.stringify(active) === JSON.stringify(afterFailure) && eventsBeforeFailure === eventsAfterFailure,
      stop: stop?.to, retired: retired?.state, retiredRole: retired?.tags.includes('role:service'),
    };
    ctx.recorder.event('sup:res-service-host-registry', observed);
    const expected = {
      requested: true, before: null, start: 'active', kind: 'vm', role: true, active: 'active',
      failed: 'failed', failedStep: 'verify', namedFailure: true, unchanged: true,
      stop: 'stopped', retired: 'retired', retiredRole: true,
    };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, reason: 'service-host-lifecycle-mismatch', diff: JSON.stringify({ observed, expected }) };
  },
}];
