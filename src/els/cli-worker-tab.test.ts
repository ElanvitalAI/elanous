import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startElsServer } from './server.js';
import { codexHandEventToWorker, openClaudeStreamWorkerSession, openCodexWorkerSession } from '../agent-mission/cli-worker-session.js';
import { createFakeClaudeStream, createFakeCodexAppServer } from '../ux-sim/sim-world/worker/cli-worker-devices.js';
import { openCliWorkerTab } from './cli-worker-tab.js';
import { createUnifiedWorkerRegistry, isWorkerSourceKind } from './worker-registry.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { tabBadge } from './tab-badge.js';
import type { PaneState } from './space.js';
import type { ElsResult } from './core.js';
import type { MessageEnvelope } from '../worker/contract.js';

async function until(check: () => boolean) {
  for (let i = 0; i < 2000; i++) { if (check()) return; await new Promise(resolve => setImmediate(resolve)); }
  throw new Error('timed out');
}

test('codex approval and completion become worker-contract events', () => {
  expect(codexHandEventToWorker('request.opened', {})).toMatchObject([{ kind: 'state', state: 'needs-approval' }]);
  expect(codexHandEventToWorker('turn.terminal', { status: 'completed' })).toEqual([{ kind: 'state', state: 'done' }, { kind: 'result', ok: true }]);
});

test('codex permission approval uses the permissions response shape', async () => {
  const fake = createFakeCodexAppServer('fake-only', 'item/permissions/requestApproval');
  const session = await openCodexWorkerSession(fake.client);
  const events: unknown[] = [];
  session.onEvent(event => events.push(event));
  try {
    await session.send('work');
    await until(() => events.some(event => (event as { state?: string }).state === 'needs-approval'));
    await session.answer(true);
    await until(() => fake.device.approvalResponses.length === 1);
    expect(fake.device.approvalResponses[0]).toEqual({ permissions: { network: { enabled: true } } });
  } finally { await session.close(); }
});

test('codex transport exit reports failure instead of leaving a worker running', async () => {
  const fake = createFakeCodexAppServer('fake-only');
  const session = await openCodexWorkerSession(fake.client);
  const events: unknown[] = [];
  session.onEvent(event => events.push(event));
  fake.client._markExit(1, null);
  expect(events).toEqual([{ kind: 'state', state: 'failed' }, { kind: 'result', ok: false }]);
  await session.close();
});

test('claude stream EOF reports failure instead of leaving a worker running', async () => {
  const fake = createFakeClaudeStream('fake-only');
  const session = openClaudeStreamWorkerSession(fake);
  const events: unknown[] = [];
  session.onEvent(event => events.push(event));
  fake.stdout.end();
  await until(() => events.length > 0);
  expect(events).toEqual([{ kind: 'state', state: 'failed' }, { kind: 'result', ok: false }]);
  await session.close();
});

test('production els server registers a CLI tab in the shared worker ledger', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'els-cli-worker-'));
  const store = new WorkerRegistryStore(':memory:');
  const started = await startElsServer({ stateRoot, stall: false, mailWake: false, workerLedger: store, shellWorkerSession: false });
  if (!('server' in started)) throw new Error(started.message);
  const fake = createFakeCodexAppServer('fake-only');
  const session = await openCodexWorkerSession(fake.client);
  try {
    const tab = await openCliWorkerTab({ core: started.core, registry: started.workerRegistry, session, owner: 'test-seat', ws: 'HQ', cwd: stateRoot, title: 'hand' });
    expect(store.getWorker(tab.worker.id)).toMatchObject({ kind: 'cli', owner: 'test-seat', paneId: tab.pane });
    const completions: unknown[] = [];
    started.workerRegistry.onCompletion(event => completions.push(event));
    const envelope: MessageEnvelope = { id: 'live-test', from: 'OP', to: tab.pane, kind: 'request', priority: 'normal', body: 'do work' };
    expect((await tab.deliver('send', envelope)).ok).toBe(true);
    await until(() => tab.state() === 'needs-approval');
    expect(store.getWorker(tab.worker.id)?.actualState).toBe('needs-approval');
    expect((await tab.deliver('steer', envelope)).ok).toBe(true);
    await tab.answer(true);
    await until(() => completions.length === 1);
    expect(store.getWorker(tab.worker.id)?.actualState).toBe('done');
    expect(completions[0]).toMatchObject({ workerId: tab.worker.id, kind: 'cli', outcome: 'done' });
  } finally {
    await session.close();
    await started.close();
    store.close();
    rmSync(stateRoot, { recursive: true, force: true });
  }
});

test('CLI registry row retains the pane identity', () => {
  expect(isWorkerSourceKind('cli')).toBe(true);
  const store = new WorkerRegistryStore(':memory:');
  const registry = createUnifiedWorkerRegistry({ store });
  registry.register({ id: 'pane-identity', kind: 'cli', title: 'hand', host: null, place: { runtime: 'process' }, state: 'working', stop() {}, onCompletion() { return { dispose() {} }; } });
  expect(store.getWorker('pane-identity')).toMatchObject({ kind: 'cli', paneId: 'pane-identity' });
  registry.dispose();
  store.close();
});

test('pod registry projection remains pod', () => {
  const registry = createUnifiedWorkerRegistry();
  registry.register({ id: 'pod', kind: 'pod', title: 'pod', host: null, place: { runtime: 'process' }, state: 'working', stop() {}, onCompletion() { return { dispose() {} }; } });
  expect(registry.list()).toMatchObject([{ id: 'pod', kind: 'pod' }]);
  registry.dispose();
});

for (const engine of ['codex', 'claude'] as const) {
  test(`${engine} fake session: one registry worker, approval badge, envelope send and steer, completion`, async () => {
    const sentinel = 'fake-secret-314159';
    const fake = engine === 'codex' ? createFakeCodexAppServer(sentinel) : createFakeClaudeStream(sentinel);
    const session = 'client' in fake ? await openCodexWorkerSession(fake.client) : openClaudeStreamWorkerSession(fake);
    let paneState: PaneState = 'working';
    const core = {
      openVirtual: (): ElsResult => ({ exitCode: 0, message: JSON.stringify({ pane: 'pane-1' }) }),
      patchVirtual: (_id: string, patch: { state?: PaneState }): ElsResult => { if (patch.state) paneState = patch.state; return { exitCode: 0, message: '' }; },
      closeVirtual: (): ElsResult => ({ exitCode: 0, message: '' }),
    };
    const registry = createUnifiedWorkerRegistry();
    const events: unknown[] = [];
    registry.onCompletion(event => events.push(event));
    const tab = await openCliWorkerTab({ core, registry, session, owner: 'test-seat', ws: 'sim', cwd: '/', title: engine });
    expect(registry.list()).toMatchObject([{ id: 'pane-1', kind: 'cli', state: 'working' }]);
    const envelope: MessageEnvelope = { id: '1', from: 'OP', to: tab.pane, kind: 'request', priority: 'normal', body: 'do work' };
    expect((await tab.deliver('send', envelope)).ok).toBe(true);
    await until(() => tab.state() === 'needs-approval');
    expect(tabBadge({ state: paneState }, 0).label).toBe('[? needs-approval]');
    expect((await tab.deliver('steer', envelope)).ok).toBe(true);
    expect((await tab.deliver('steer', envelope)).ok).toBe(false);
    await tab.answer(true);
    await until(() => events.length === 1);
    expect(events[0]).toMatchObject({ workerId: 'pane-1', kind: 'cli', outcome: 'done', reason: null });
    expect(fake.device.sends).toEqual(['do work']);
    expect(fake.device.steers).toEqual(['do work']);
    expect(JSON.stringify([events, registry.list(), paneState])).not.toContain(sentinel);
    registry.dispose();
  });

  test(`${engine} stop uses the same completion event shape as shell`, async () => {
    const fake = engine === 'codex' ? createFakeCodexAppServer('fake-only') : createFakeClaudeStream('fake-only');
    const session = 'client' in fake ? await openCodexWorkerSession(fake.client) : openClaudeStreamWorkerSession(fake);
    const core = {
      openVirtual: (): ElsResult => ({ exitCode: 0, message: '{"pane":"cli"}' }),
      patchVirtual: (): ElsResult => ({ exitCode: 0, message: '' }),
      closeVirtual: (): ElsResult => ({ exitCode: 0, message: '' }),
    };
    const registry = createUnifiedWorkerRegistry();
    let shellStopped = false;
    registry.register({ id: 'shell', kind: 'shell', title: 'shell', host: null, state: 'working', stop() { shellStopped = true; }, onCompletion() { return { dispose() {} }; } });
    const events: import('./worker-registry.js').WorkerCompletionEvent[] = [];
    registry.onCompletion(event => events.push(event));
    const tab = await openCliWorkerTab({ core, registry, session, owner: 'test-seat', ws: 'sim', cwd: '/', title: engine });
    const envelope: MessageEnvelope = { id: '1', from: 'OP', to: tab.pane, kind: 'request', priority: 'normal', body: 'work' };
    expect((await tab.deliver('send', envelope)).ok).toBe(true);
    await until(() => tab.state() === 'needs-approval');
    expect(registry.stop('shell', 'stop')).toBe(true);
    expect(tab.stop('stop')).toBe(true);
    await until(() => fake.device.interrupts === 1);
    expect(shellStopped).toBe(true);
    expect(events.map(event => [event.kind, event.outcome, event.reason])).toEqual([['shell', 'stopped', 'stop'], ['cli', 'stopped', 'stop']]);
    expect(Object.keys(events[0]!).sort()).toEqual(Object.keys(events[1]!).sort());
    registry.dispose();
  });
}
