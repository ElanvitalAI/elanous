import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyFakeState, fakeServiceCloud, type FakeCloudState } from '../../../res-graphs/service-host-fake.js';
import { loadServicePolicy, loadServices, reconcileServices, requestService, requestServiceStop } from '../../../res-graphs/service-host.js';
import { openMsgStoreReadOnly } from '../../../msg/msg-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resRoot } from '../../../res-graphs/burst.js';

// Keep the fake cloud and all graph subprocesses inside this universe.
if (import.meta.main) {
  const { tickDeps } = await import('../../../loops/trigger-cli.js');
  const { openTriggerRegistry, promoteTrigger, readTriggerDecl, registerTrigger, tickTriggers } = await import('../../../loops/trigger-registry.js');
  const repo = resolve(import.meta.dir, '../../../..');
  const root = process.argv[2]!;
  if (!root || process.env.ELANOUS_SEAT_STATE !== root || process.env.ELANOUS_SERVICE_CLOUD_FAKE !== join(root, 'graph-cloud.json')) {
    throw new Error('isolated service trigger requires its own seat and fake cloud');
  }
  const db = openTriggerRegistry(root, repo);
  try {
    const decl = readTriggerDecl('graphs/triggers/res-burst-lease.yaml', repo);
    registerTrigger(db, decl, { packageRoot: repo });
    const deps = tickDeps({ launcher: null, isolate: null, hqGate: null }, repo, root);
    deps.probes!.burstPool = () => []; // no unrelated ready-stale wake
    await promoteTrigger(db, decl.graphId, deps, 'isolated service simulation');
    const events = await tickTriggers(db, deps, { only: decl.graphId });
    writeFileSync(join(root, 'events.json'), JSON.stringify(events));
  } finally { db.close(); }
}

export async function runServiceTrigger(root: string) {
  mkdirSync(root, { recursive: true });
  const ledger = resRoot(root);
  const cloudPath = join(root, 'graph-cloud.json');
  const state = emptyFakeState();
  const cloud = fakeServiceCloud(state, () => writeFileSync(cloudPath, JSON.stringify(state)));
  const policy = loadServicePolicy();
  const now = new Date('2026-12-21T00:00:00Z');
  requestService(ledger, policy, { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' }, now);
  reconcileServices(ledger, { policy, cloud, ledgerPath: resourceLedgerPath(root), tailnetKey: () => 'sim-key', stateRoot: root });
  const before = requestServiceStop(ledger, 'sim-service', now);
  const child = Bun.spawn([process.execPath, import.meta.path, root], {
    env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, NODE_ENV: 'test', ELANOUS_SEAT_STATE: root, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: root,
      ELANOUS_SERVICE_CLOUD_FAKE: cloudPath }, stdout: 'ignore', stderr: 'pipe',
  });
  const error = await new Response(child.stderr).text();
  if (await child.exited) throw new Error(error);
  return { before, events: JSON.parse(readFileSync(join(root, 'events.json'), 'utf8')),
    graphAfter: loadServices(ledger)[0], after: JSON.parse(readFileSync(cloudPath, 'utf8')) as FakeCloudState };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RES-SERVICE-LEASE-GRAPH',
  title: 'Service stop clears resources and exhausted failure reaches guardian',
  async run(ctx) {
    const policy = loadServicePolicy();
    const now = new Date('2026-12-21T00:00:00Z');
    const root = join(ctx.universeRoot, 'service');
    const cloudPath = join(ctx.universeRoot, 'cloud.json');
    const cloudState = emptyFakeState();
    const cloud = fakeServiceCloud(cloudState, () => writeFileSync(cloudPath, JSON.stringify(cloudState)));
    const req = { name: 'sim-service', dns: null, secrets: [], reason: 'simulation', requester: 'simulation' };
    const requested = requestService(root, policy, req, now);
    const active = reconcileServices(root, { policy, cloud, now: () => now, tailnetKey: () => 'sim-key', stateRoot: ctx.universeRoot });
    const stop = requestServiceStop(root, req.name, now);
    ctx.recorder.event('service.stop-requested', { requested: requested.ok, state: stop?.state, stopRequestedAt: stop?.stopRequestedAt });
    const cli = await simCli(['--config-dir', ctx.universeRoot, 'res', 'lease', 'service-tick', '--root', root, '--json'], {
      mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['res', 'lease', 'service-tick']],
      env: { ELANOUS_SERVICE_CLOUD_FAKE: cloudPath },
    });
    let moved: unknown;
    try { moved = JSON.parse(cli.stdout).moved; } catch { moved = null; }
    const after = JSON.parse(readFileSync(cloudPath, 'utf8')) as FakeCloudState;
    const remnants = { identities: after.identities, bindings: after.bindings, addresses: after.addresses, firewalls: after.firewalls,
      instances: after.instances, records: after.records, tailnet: after.tailnet };
    const graph = await runServiceTrigger(join(ctx.universeRoot, 'graph-service'));
    const failureRoot = join(ctx.universeRoot, 'failure');
    const failedState = emptyFakeState();
    const failureDeps = { policy, cloud: fakeServiceCloud(failedState), now: () => now, tailnetKey: () => null, stateRoot: ctx.universeRoot };
    const failureRequest = requestService(failureRoot, policy, req, now);
    for (let i = 0; i < policy.caps.maxAttempts; i++) {
      failedState.failOnce.push('instance');
      reconcileServices(failureRoot, failureDeps);
    }
    const failed = loadServices(failureRoot)[0];
    const held = reconcileServices(failureRoot, failureDeps);
    const msgPath = join(ctx.universeRoot, 'msg', 'messages.db');
    const store = existsSync(msgPath) ? openMsgStoreReadOnly(msgPath) : null;
    let cards: Array<{ kind: string; body: string }> = [];
    try { cards = (store?.list('GUARDIAN') ?? []).map(card => ({ kind: card.kind ?? '', body: card.body })); } finally { store?.close(); }
    const observed = { active, cliExit: cli.exitCode, moved, remnants, graph, failed, held, cards: cards.map(c => ({ kind: c.kind, body: c.body })) };
    ctx.recorder.event('service.reconciled', observed);
    const empty = { identities: [], bindings: [], addresses: {}, firewalls: [], instances: [], records: {}, tailnet: [] };
    const ok = requested.ok && active?.[0]?.to === 'active' && !!stop && cli.exitCode === 0
      && Array.isArray(moved) && moved[0]?.to === 'stopped' && JSON.stringify(remnants) === JSON.stringify(empty)
      && graph.before?.state === 'active' && !!graph.before.stopRequestedAt
      && graph.graphAfter?.state === 'stopped' && graph.after.instances.length === 0
      && failureRequest.ok && failed?.state === 'failed' && failed.attempts === policy.caps.maxAttempts
      && Array.isArray(held) && held.length === 0 && cards.length === 1 && cards[0]?.kind === 'request'
      && !!cards[0]?.body.includes(req.name);
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
