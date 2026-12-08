import { join } from 'node:path';
import { openCodexWorkerSession } from '../../../agent-mission/cli-worker-session.js';
import { openCliWorkerTab } from '../../../els/cli-worker-tab.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { createUnifiedWorkerRegistry, type UnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../../els/worker-registry.js';
import { AgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createShellRegistry } from '../../../shell-runner/registry.js';
import { createShellWorkerSessionBridge } from '../../../shell-runner/shell-worker-session.js';
import { spawnHarnessWorker } from '../../../turn-capsule/harness-worker.js';
import { makeSimShellHandle } from '../supervisors/shell-worker-session.js';
import { createFakeCodexAppServer } from '../worker/cli-worker-devices.js';
import type { SimWorldScenario } from '../types.js';

// WORKER-UNIFY-DONE-NOTIFY — four worker kinds (shell · subagent · external CLI · child harness) finish through ONE
// completion path (UnifiedWorkerRegistry.onCompletion). Edge scenes: a subscriber that throws is a recorded
// non-arrival (never a silent loss, never a broken stream) · four completions injected together all arrive once.

const EXPECTED = ['shell:shell-sim:done', 'eln:agent:done', 'cli:done', 'eln:child:done'];

interface Rig {
  readonly registry: UnifiedWorkerRegistry;
  readonly failures: string[];
  /** Fire the four completions; `together` starts them all before awaiting any (concurrent injection). */
  fire(together: boolean): Promise<string>;
  close(): Promise<void>;
}

async function rig(root: string): Promise<Rig> {
  let journal = emptyJournal();
  const core = createElsCore({ load: () => journal, save: next => { journal = next; }, spawn: () => { throw new Error('unexpected PTY'); }, isCwdDirectory: async () => true });
  const store = new WorkerRegistryStore(join(root, 'workers.sqlite'));
  const failures: string[] = [];
  const registry = createUnifiedWorkerRegistry({ store, onDeliveryFailure: (event: WorkerCompletionEvent, error) => failures.push(`${event.kind}:${event.workerId}:${String(error)}`) });
  const shells = createShellRegistry();
  const bridge = createShellWorkerSessionBridge({ shellRegistry: shells, elsCore: core, store, ws: 'sim', cwd: root, bindOnRegister: 'explicit' });
  const agent = new AgentWorkerBridge({ store, tabs: registry });
  const fake = createFakeCodexAppServer('synthetic');
  const session = await openCodexWorkerSession(fake.client);
  return {
    registry,
    failures,
    async fire(together) {
      const cli = async (): Promise<string> => {
        const tab = await openCliWorkerTab({ core, registry, session, ws: 'sim', cwd: root, title: 'cli', owner: 'parent' });
        await tab.deliver('send', { id: 'request', from: 'parent', to: tab.pane, kind: 'request', priority: 'normal', body: 'work' });
        for (let i = 0; i < 2000 && tab.state() !== 'needs-approval'; i++) await new Promise(resolve => setImmediate(resolve));
        if (tab.state() !== 'needs-approval') throw new Error('CLI approval timeout');
        await tab.answer(true);
        for (let i = 0; i < 2000 && tab.state() !== 'done'; i++) await new Promise(resolve => setImmediate(resolve));
        return tab.pane;
      };
      const shell = (): void => { const s = makeSimShellHandle('sim'); bridge.registerShell(s.handle); s.done(0, 100); };
      const sub = (): void => { agent.spawnWorker({ workerId: 'agent', kind: 'pane-agent', goal: 'work', parent: 'parent', fanout: 'sim' }); agent.recordCompletion('agent', { state: 'done' }); };
      const child = (): void => {
        const c = spawnHarnessWorker({ workerId: 'child', kind: 'goal-loop', goal: 'work', sessionId: 'sim', unifiedRegistry: registry, onStop() {} });
        c.complete({ type: 'capsule-done', capsuleId: 'goal-loop:child', kind: 'harness', sessionId: 'sim', startedAt: 1, endedAt: 2, status: 'ok', summary: 'done' });
      };
      if (!together) { shell(); sub(); const pane = await cli(); child(); return pane; }
      const pending = cli();
      shell(); sub(); child();
      return pending;
    },
    async close() { await session.close(); bridge.dispose(); shells.dispose(); registry.dispose(); store.close(); },
  };
}

const norm = (events: readonly string[], pane: string): string[] => events.map(event => event === `cli:${pane}:done` ? 'cli:done' : event);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKER-UNIFY-DONE-NOTIFY',
  title: 'Four worker completion sources share one notification path',
  async run(ctx) {
    const r = await rig(ctx.universeRoot);
    const events: string[] = [];
    r.registry.onCompletion(event => events.push(`${event.kind}:${event.workerId}:${event.outcome}`));
    try {
      const normalized = norm(events, await r.fire(false));
      ctx.recorder.event('worker-completions', { events: normalized });
      if (JSON.stringify(normalized) !== JSON.stringify(EXPECTED)) return { ok: false, reason: 'completion notifications mismatch', diff: JSON.stringify({ expected: EXPECTED, actual: normalized }) };
      return { ok: true };
    } finally { await r.close(); }
  },
}, {
  id: 'WORKER-UNIFY-DONE-NOTIFY-DELIVERY-FAIL',
  title: 'A completion subscriber that throws is a recorded non-arrival; the other subscriber still receives all four',
  async run(ctx) {
    const r = await rig(ctx.universeRoot);
    const owner: string[] = [];
    r.registry.onCompletion(() => { throw new Error('owner inbox down'); });
    r.registry.onCompletion(event => owner.push(`${event.kind}:${event.workerId}:${event.outcome}`));
    try {
      const pane = await r.fire(false);
      const received = norm(owner, pane);
      const failed = r.failures.map(f => f.startsWith(`cli:${pane}:`) ? `cli:${f.slice(`cli:${pane}:`.length)}` : f);
      ctx.recorder.event('worker-completion-delivery', { received, failed });
      if (JSON.stringify(received) !== JSON.stringify(EXPECTED)) return { ok: false, reason: 'healthy subscriber lost completions after a sibling threw', diff: JSON.stringify({ expected: EXPECTED, actual: received }) };
      if (failed.length !== EXPECTED.length || !failed.every(f => f.endsWith('Error: owner inbox down'))) return { ok: false, reason: 'delivery failure not recorded once per completion', diff: JSON.stringify({ failed }) };
      return { ok: true };
    } finally { await r.close(); }
  },
}, {
  id: 'WORKER-UNIFY-DONE-NOTIFY-CONCURRENT',
  title: 'Four completions injected together each reach the owner exactly once',
  async run(ctx) {
    const r = await rig(ctx.universeRoot);
    const owner: string[] = [];
    r.registry.onCompletion(event => owner.push(`${event.kind}:${event.workerId}:${event.outcome}`));
    try {
      const received = norm(owner, await r.fire(true));
      ctx.recorder.event('worker-completions-concurrent', { received });
      const missing = EXPECTED.filter(e => received.filter(x => x === e).length !== 1);
      if (received.length !== EXPECTED.length || missing.length) return { ok: false, reason: 'concurrent completions lost or duplicated', diff: JSON.stringify({ expected: EXPECTED, actual: received, missing }) };
      if (r.failures.length) return { ok: false, reason: 'unexpected delivery failures', diff: JSON.stringify(r.failures) };
      return { ok: true };
    } finally { await r.close(); }
  },
}];
