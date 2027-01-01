import { globalAgentRegistry } from '../../../agent/registry.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import { withFakeModelScene } from '../../fake-llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-65414-PROOF',
  title: 'Default Agent waits while explicit background Agent completes under its ticket',
  async run(ctx) {
    return withFakeModelScene({
      ordinaryTool: 'Read',
      steps: [{ type: 'text', delta: 'proof answer' }],
      requests: [],
    }, async () => {
      const opts = {
        allowDefaultBridge: false,
        hostTools: [{ name: 'Read', description: 'Read a file', parameters: { type: 'object' } }],
        resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'Respond.', tools: ['Read'] }),
      };
      const foreground = await dispatchAgent({ description: 'default child', prompt: 'respond' }, opts);
      const events: Array<{ id: string; state: string; result: string | undefined }> = [];
      let wake: (() => void) | undefined;
      const subscription = globalAgentRegistry.onTaskDone(task => {
        events.push({ id: task.id, state: task.state, result: task.result });
        wake?.();
      });
      try {
        const background = await dispatchAgent({ description: 'background child', prompt: 'respond', run_in_background: true }, opts);
        // source: 내부 문서 `SIMKIT` §7 — bound a missing terminal event.
        const deadline = Date.now() + 5000;
        while (!events.some(event => event.id === background.taskId) && Date.now() < deadline) {
          // Wait for the registry event, not a guessed child execution time.
          await new Promise<void>(resolve => { const timer = setTimeout(resolve, Math.max(0, deadline - Date.now())); wake = () => { clearTimeout(timer); resolve(); }; });
        }
        const matching = events.filter(event => event.id === background.taskId);
        const checks = {
          foreground: foreground.background !== true && foreground.output === 'proof answer',
          background: background.background === true && matching.length === 1 && matching[0]?.state === 'done' && matching[0]?.result === 'proof answer',
        };
        ctx.recorder.event('agent-default-and-background', checks);
        return checks.foreground && checks.background ? { ok: true } : { ok: false, reason: 'Agent dispatch contract failed', diff: JSON.stringify({ checks, foreground, background, matching }) };
      } finally {
        subscription.dispose();
      }
    });
  },
}];
