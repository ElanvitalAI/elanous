// Exercise the real agent dispatch, worker bridge, tab projection and output doors with only the brain faked.
import { join } from 'node:path';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { dispatchAgentOutput } from '../../../agent/agent-output-tool.js';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import { AgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

function brain(text: string) {
  let release!: () => void;
  let started!: () => void;
  let markAborted!: () => void;
  const aborted = new Promise<boolean>(r => { markAborted = () => r(true); });
  const gate = new Promise<void>(r => { release = r; });
  const ready = new Promise<void>(r => { started = r; });
  const provider: LLMProvider = {
    name: 'sim-brain', defaultModel: 'fake', available: () => true,
    async *streamChat(_messages, opts): AsyncGenerator<LLMStreamEvent> {
      started();
      await new Promise<void>((resolve, reject) => {
        if (opts?.signal?.aborted) return reject(new Error('aborted'));
        const abort = () => { markAborted(); reject(new Error('aborted')); };
        opts?.signal?.addEventListener('abort', abort, { once: true });
        void gate.then(() => { opts?.signal?.removeEventListener('abort', abort); resolve(); });
      });
      yield { type: 'text', delta: text };
    },
    async *chat() { yield text; },
  };
  return { provider, ready, release, aborted };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-1530B566A0A422DECA86D3ED-PROOF',
  title: 'Three background child tabs stop independently',
  async run(ctx) {
    const store = new WorkerRegistryStore(join(ctx.universeRoot, 'children.sqlite'));
    const tabs = createUnifiedWorkerRegistry({ store, autoRegisterHosts: true });
    const bridge = new AgentWorkerBridge({ store, tabs });
    const brains = [brain('child one complete'), brain('child two must stop'), brain('child three complete')];
    const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
    try {
      const rows = await Promise.all(brains.map((b, i) => dispatchAgent(
        { description: `child ${i + 1}`, prompt: 'work', subagent_type: 'probe', run_in_background: true },
        { provider: b.provider, resolveAgentDef: () => ({ name: 'probe', description: 'probe', systemPrompt: 'work' }), parentTurnId: 'turn-sc', parentSessionId: 'session-sc', workerBridge: bridge },
      )));
      await Promise.all(brains.map(b => b.ready));
      const projected = bridge.listElsChildTabs({ parent: 'turn-sc' });
      check(projected.length === 3 && rows.every(r => projected.some(t => t.paneId === `els-tab:${r.taskId}` && t.state === 'working')) && tabs.list().filter(t => rows.some(r => r.taskId === t.id)).length === 3, 'expected three corresponding working tabs');
      const stopped = tabs.stop(rows[1]!.taskId, 'user-stop');
      check(await Promise.race([brains[1]!.aborted, new Promise<boolean>(r => setTimeout(() => r(false), 500))]), 'expected child two runtime abort');
      check(stopped === true && tabs.stop(rows[1]!.taskId, 'again') === false, 'expected tab stop to succeed once');
      check(store.getWorker(rows[1]!.taskId)?.actualState === 'failed' && store.getWorker(rows[0]!.taskId)?.actualState === 'working' && store.getWorker(rows[2]!.taskId)?.actualState === 'working', 'expected stopped child failed and siblings working');
      brains[0]!.release(); brains[2]!.release();
      const outputs = await Promise.all([0, 2].map(i => dispatchAgentOutput({ taskId: rows[i]!.taskId, block: true, timeoutMs: 5000 }, { registry: globalAgentRegistry, workerBridge: bridge })));
      check(outputs[0]?.state === 'done' && outputs[0]?.text === 'child one complete' && outputs[1]?.state === 'done' && outputs[1]?.text === 'child three complete', 'expected both sibling outputs to complete');
      check(store.getWorker(rows[0]!.taskId)?.actualState === 'done' && store.getWorker(rows[2]!.taskId)?.actualState === 'done' && store.getWorker(rows[1]!.taskId)?.actualState === 'failed', 'expected terminal sibling states and stopped child');
      check(bridge.listContractEvents(rows[1]!.taskId).some(e => e.event.kind === 'result' && e.event.ok === false), 'expected failed result for stopped child');
      return { ok: true };
    } catch (e) {
      return { ok: false, diff: String(e) };
    } finally {
      brains.forEach(b => b.release());
      store.close();
    }
  },
}];
