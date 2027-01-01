import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMProvider } from '../../../llm.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { globalTaskNotificationQueue } from '../../../agent/task-notification.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const syncAgentScenario: SimWorldScenario = {
  id: 'GOAL-SHARED-RED-5CC9B0391711C1FDEFB7C43B-PROOF',
  title: 'Explicit synchronous Agent remains attached',
  async run(ctx) {
    const sentinel = join(ctx.universeRoot, 'unrelated-change.txt');
    writeFileSync(sentinel, 'unrelated pull request change\n');
    let release!: () => void;
    let started!: () => void;
    const running = new Promise<void>(resolve => { started = resolve; });
    const hold = new Promise<void>(resolve => { release = resolve; });
    const provider: LLMProvider = {
      name: 'sim-gated', defaultModel: 'sim-gated', available: () => true,
      async *streamChat() { started(); await hold; yield { type: 'text', delta: 'child complete' }; },
      async *chat() {},
    };
    const session = `sim-sync-${ctx.seed}-${ctx.engine}`;
    const result = dispatchAgent({ description: 'synchronous child', prompt: 'complete work', run_in_background: false }, {
      provider, cwd: ctx.universeRoot, parentSessionId: session,
      resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }),
    });
    let first: 'waiting' | 'returned' = 'returned';
    try {
      await running;
      first = await Promise.race([result.then(() => 'returned' as const), new Promise<'waiting'>(resolve => setTimeout(() => resolve('waiting'), 10500))]);
    } finally { release(); }
    const completed = await result;
    const notices = globalTaskNotificationQueue.drainForParentSession(session);
    const wrong: string[] = [];
    if (first !== 'waiting') wrong.push('explicit synchronous Agent detached before completion');
    if (completed.background === true || !completed.output.includes('child complete')) wrong.push('synchronous result missing');
    if (notices.length !== 0) wrong.push('synchronous Agent delivered a background notification');
    if (readFileSync(sentinel, 'utf8') !== 'unrelated pull request change\n') wrong.push('unrelated change was modified');
    ctx.recorder.event('sync-agent-check', { first, background: completed.background ?? false, output: completed.output, notices: notices.length });
    return wrong.length ? simWorldFailure(wrong.join('; ')) : { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  syncAgentScenario,
  { ...syncAgentScenario, id: 'GOAL-LAND-REPAIR-63700-PROOF' },
];
