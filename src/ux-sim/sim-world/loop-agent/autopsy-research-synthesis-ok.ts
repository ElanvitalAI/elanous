import { runCoreTurn } from '../../../core-turn/run-core-turn.js';
import type { LLMProvider } from '../../../llm.js';
import { summarizeRunLedger } from '../../../loop-agent/bodies/run-lifecycle-shared.js';
import { registerResearchRun } from '../../../nexus/api/research-run-observer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTOPSY-RUN-NATURAL-LANGUAGE-RESEARCH-SYNTHESIS-OK',
  title: 'Late cancellation preserves a completed research run',
  async run(ctx) {
    const signal = new AbortController();
    const ledger: string[] = [];
    const answer = 'Synthesized research answer.';
    const runId = `research-synthesis-${ctx.seed}`;
    let calls = 0;
    let delivered = false;
    const provider: LLMProvider = {
      name: 'synthetic-research',
      defaultModel: 'synthetic-research',
      available: () => true,
      async *chat() { yield answer; },
      async *streamChat() {
        yield { type: 'text', delta: ++calls === 1 ? 'Provisional answer.' : answer };
      },
    };
    const request = 'deep research: why are bond yields rising?';
    await runCoreTurn({
      sessionId: runId, runId, userText: request,
      messages: [{ role: 'user', content: request }],
      signal: signal.signal, initialProvider: provider, tools: [],
      dispatchTool: async () => null,
      callbacks: {
        onTurnComplete(messages) {
          if (messages.at(-1)?.content !== answer) return;
          delivered = true;
          signal.abort();
          ctx.recorder.event('cancel-during-answer-delivery', { runId });
        },
      },
    }, {
      stallSeat: null,
      researchQuestionLadderRunner: async () => ({ ok: true, output: 'Synthetic bond evidence.', sourceUrls: [] }),
      researchRunObserverFactory: id => registerResearchRun(id, {
        append(entry) {
          ledger.push(JSON.stringify(entry));
          ctx.recorder.event(entry.event, entry.data);
        },
        publish() {},
      }),
    });
    const summary = summarizeRunLedger(runId, ledger.join('\n'));
    if (delivered && summary?.lastNodeOutcome === 'synthesis:ok' && summary.terminal?.cls === 'completed' && !summary.terminal.failed) {
      return { ok: true };
    }
    return { ok: false, reason: 'Research did not stay completed after answer delivery', diff: JSON.stringify({ delivered, summary }) };
  },
}];
