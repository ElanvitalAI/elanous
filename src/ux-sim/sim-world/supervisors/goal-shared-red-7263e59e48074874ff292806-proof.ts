import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMProvider } from '../../../llm.js';
import { globalTaskNotificationQueue } from '../../../agent/task-notification.js';
import { AGENT_TOOL_BACKGROUND_FANOUT_CEILING, dispatchAgent } from '../../../skills/tools/agent.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-7263E59E48074874FF292806-PROOF',
  title: 'Queued work completes under its original ticket',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const unrelated = join(ctx.universeRoot, 'unrelated-pr.txt');
    writeFileSync(unrelated, 'unrelated change\n');
    const releases: Array<() => void> = [];
    let calls = 0;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake', available: () => true,
      async *streamChat() { calls++; await new Promise<void>(resolve => releases.push(resolve)); yield { type: 'text', delta: 'queued result' }; },
      async *chat() {},
    };
    const session = `queue-proof-${crypto.randomUUID()}`;
    const opts = { provider, parentSessionId: session, cwd: ctx.universeRoot, resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) };
    const waitFor = async (predicate: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!predicate() && Date.now() < deadline) await Bun.sleep(5);
      return predicate();
    };
    try {
      const cap = AGENT_TOOL_BACKGROUND_FANOUT_CEILING;
      for (let i = 0; i < cap; i++) await dispatchAgent({ description: `work ${i}`, prompt: `work ${i}`, run_in_background: true }, opts);
      if (!await waitFor(() => calls === cap)) return { ok: false, diff: `expected ${cap} running, got ${calls}` };
      const ticket = await dispatchAgent({ description: 'queued work', prompt: 'queued work', run_in_background: true }, opts);
      if (!ticket.output.startsWith('(queued for background — taskId=')) return { ok: false, diff: `expected queued ticket, got ${ticket.output}` };
      releases[0]!();
      if (!await waitFor(() => calls === cap + 1)) return { ok: false, diff: `queued work did not start: ${calls}` };
      releases[cap]!();
      const notified = await waitFor(() => globalTaskNotificationQueue.has(ticket.taskId));
      const notices = globalTaskNotificationQueue.drainForParentSession(session);
      const completed = ticket.background === true && notified && notices.some(n => n.taskId === ticket.taskId && n.output === 'queued result');
      const intact = readFileSync(unrelated, 'utf8') === 'unrelated change\n';
      ctx.recorder.event('queue-ticket.checked', { completed, intact });
      return completed && intact ? { ok: true } : { ok: false, diff: `original-ticket completion: ${completed}; unrelated change intact: ${intact}` };
    } finally {
      for (const release of releases) release();
    }
  },
}];
