import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createElsCore, type ElsPty } from '../src/els/core.js';
import { emptyJournal, type SpaceJournal } from '../src/els/space.js';
import { createUnifiedWorkerRegistry } from '../src/els/worker-registry.js';
import { WorkerRegistryStore } from '../src/nexus/worker-registry/store.js';
import { AgentWorkerBridge } from '../src/nexus/worker-registry/agent-worker.js';
import { createShellRegistry } from '../src/shell-runner/registry.js';
import { createShellWorkerSessionBridge } from '../src/shell-runner/shell-worker-session.js';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';
import { makeSimShellHandle } from '../src/ux-sim/sim-world/supervisors/shell-worker-session.js';

test('SimKit pack delivers all four completion events through one subscriber', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-worker-completions-'));
  const packRoot = resolve(import.meta.dir, '../src/ux-sim/worlds');
  try {
    const result = await runSimWorldPackInProcess({
      world: 'ops',
      packRoot,
      expectFile: join(packRoot, 'expect/ops/worker-unify-done-notify.json'),
      expectBaseFile: null,
      only: 'WORKER-UNIFY-DONE-NOTIFY',
      seed: 1,
      engine: 'both',
      runDir,
    });
    expect(result.rows).toMatchObject([
      { engine: 'legacy', actual: 'pass', verdict: 'pass' },
      { engine: 'graph', actual: 'pass', verdict: 'pass' },
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('subagent completion reaches the shared worker notification subscriber', () => {
  const store = new WorkerRegistryStore(':memory:');
  const registry = createUnifiedWorkerRegistry({ store });
  const bridge = new AgentWorkerBridge({ store, tabs: registry });
  const events: string[] = [];
  registry.onCompletion(event => events.push(`${event.workerId}:${event.outcome}`));
  try {
    bridge.spawnWorker({ workerId: 'synthetic-agent', kind: 'pane-agent', goal: 'work', parent: 'parent', fanout: 'sim' });
    bridge.recordCompletion('synthetic-agent', { state: 'done' });
    expect(events).toEqual(['synthetic-agent:done']);
  } finally { registry.dispose(); store.close(); }
});

test('registered adapter retains its completion reason without duplicate notification', () => {
  const registry = createUnifiedWorkerRegistry();
  const events: string[] = [];
  let finish: (outcome: 'failed', reason: string) => void = () => {};
  registry.onCompletion(event => events.push(`${event.kind}:${event.outcome}:${event.reason}`));
  try {
    registry.register({ id: 'cli', kind: 'cli', title: 'cli', host: null, state: 'working', stop() {}, onCompletion(cb) { finish = cb; return { dispose() {} }; } });
    finish('failed', 'exit 1');
    expect(events).toEqual(['cli:failed:exit 1']);
  } finally { registry.dispose(); }
});

test('store transitions notify once and stop retains its outcome', () => {
  const store = new WorkerRegistryStore(':memory:');
  const registry = createUnifiedWorkerRegistry({ store });
  const events: string[] = [];
  registry.onCompletion(event => events.push(`${event.workerId}:${event.outcome}:${event.reason}`));
  try {
    store.registerWorker({ id: 'failed-agent', kind: 'pane-agent' });
    store.setActualState('failed-agent', 'failed');
    store.setActualState('failed-agent', 'failed');
    store.registerWorker({ id: 'stopped-agent', kind: 'pane-agent' });
    expect(registry.stop('stopped-agent', 'cancelled')).toBe(false);
    expect(store.getWorker('stopped-agent')?.actualState).toBe('working');
    expect(events).toEqual(['failed-agent:failed:null']);
    const stops: (string | undefined)[] = [];
    registry.attachExisting!({ id: 'stopped-agent', kind: 'eln', title: 'agent', host: null, state: 'working', stop(reason) { stops.push(reason); }, onCompletion() { return { dispose() {} }; } });
    expect(registry.stop('stopped-agent', 'cancelled')).toBe(true);
    expect(registry.stop('stopped-agent', 'again')).toBe(false);
    expect(stops).toEqual(['cancelled']);
    expect(store.getWorker('stopped-agent')?.actualState).toBe('failed');
    expect(events).toEqual(['failed-agent:failed:null', 'stopped-agent:stopped:cancelled']);
    registry.dispose();
    store.registerWorker({ id: 'after-dispose', kind: 'shell' });
    store.setActualState('after-dispose', 'done');
    expect(events).toHaveLength(2);
  } finally { registry.dispose(); store.close(); }
});

test('session shell completion reaches the shared worker notification subscriber', () => {
  let journal: SpaceJournal = emptyJournal();
  const core = createElsCore({ load: () => journal, save: next => { journal = next; }, spawn: () => ({} as ElsPty), isCwdDirectory: async () => true });
  const store = new WorkerRegistryStore(':memory:');
  const registry = createUnifiedWorkerRegistry({ store });
  const shells = createShellRegistry();
  const bridge = createShellWorkerSessionBridge({ shellRegistry: shells, elsCore: core, store, ws: 'sim', cwd: '/tmp', bindOnRegister: 'explicit' });
  const events: string[] = [];
  registry.onCompletion(event => events.push(`${event.kind}:${event.workerId}:${event.outcome}`));
  try {
    const shell = makeSimShellHandle('synthetic');
    bridge.registerShell(shell.handle, { command: 'build' });
    shell.done(0, 100);
    expect(events).toEqual(['shell:shell-synthetic:done']);
  } finally {
    bridge.dispose(); shells.dispose(); registry.dispose(); store.close();
  }
});
