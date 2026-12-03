import { describe, expect, test } from 'bun:test';
import {
  OPEN_WEIGHT_TOOL_DISCIPLINE,
  CODEX_TOOL_DISCIPLINE,
  SEAT_TOOL_LOOP_MAX_TURNS,
  streamLLMWithTools,
  type LLMMessage,
  type LLMProvider,
} from '../src/llm.js';
import { getModelFamily } from '../src/models/prompts.js';
import { resolveUnifiedTurnPolicy } from '../src/llm/family-tool-policy.js';

describe('FAMILY-SPLIT-DROP end-to-end streamLLMWithTools integration', () => {
  test('gpt-6.1 (family gpt) and GLM-5.3 (family open-weight) run seat turns under unified policy without family discipline split', async () => {
    expect(getModelFamily('gpt-6.1-terra')).toBe('gpt');
    expect(getModelFamily('openrouter/z-ai/glm-5.3')).toBe('open-weight');
    expect(SEAT_TOOL_LOOP_MAX_TURNS).toBe(400);

    for (const model of ['gpt-6.1-terra', 'openrouter/z-ai/glm-5.3', 'gpt-5.6-terra']) {
      const seen: LLMMessage[][] = [];
      const provider: LLMProvider = {
        name: 'capturing-seat',
        defaultModel: model,
        available: () => true,
        async *streamChat(messages) {
          seen.push(messages.map((m) => ({ ...m })));
          yield { type: 'text', delta: 'seat-ok' } as const;
        },
        async *chat() {},
      };
      const out = await streamLLMWithTools(
        [{ role: 'user', content: 'verify unified seat turn' }],
        { onText() {}, dispatchTool: async () => 'ok' },
        {
          provider,
          model,
          seatLoop: true,
          tools: [{ name: 'Read', description: 'read file', parameters: { type: 'object' } }],
        },
      );
      expect(out).toBe('seat-ok');
      const transmitted = seen[0] ?? [];
      expect(transmitted.some((m) => m.content === OPEN_WEIGHT_TOOL_DISCIPLINE)).toBe(false);
      expect(transmitted.some((m) => m.content === CODEX_TOOL_DISCIPLINE)).toBe(false);
    }
  });

  test('member chat cap 24 allows a 16-turn G6 multi-step workload on GLM-5.3 and gpt-6.1 to finish naturally without cap-12 truncation', async () => {
    for (const model of ['openrouter/z-ai/glm-5.3', 'gpt-6.1-terra']) {
      const family = getModelFamily(model);
      const dec = resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: family });
      expect(dec.maxTurns).toBe(24);
      expect(dec.explorationExempt).toBe(true);
      expect(dec.inspectBudgetExempt).toBe(true);

      let turn = 0;
      let dispatched = 0;
      const provider: LLMProvider = {
        name: 'capturing-member',
        defaultModel: model,
        available: () => true,
        async *streamChat() {
          turn += 1;
          if (turn <= 15) {
            yield { type: 'tool_call', id: `tc-${turn}`, name: 'Read', args: { file_path: `/tmp/f-${turn}.ts` } } as const;
          } else {
            yield { type: 'text', delta: 'g6-finished-naturally' } as const;
          }
        },
        async *chat() {},
      };

      const out = await streamLLMWithTools(
        [{ role: 'user', content: 'inspect 15 files and summarize' }],
        {
          onText() {},
          dispatchTool: async () => {
            dispatched += 1;
            return `content-${dispatched}`;
          },
        },
        {
          provider,
          model,
          seatLoop: false,
          memberChat: true,
          tools: [{ name: 'Read', description: 'read file', parameters: { type: 'object' } }],
        },
      );

      expect(dispatched).toBe(15);
      expect(turn).toBe(16);
      expect(out).toBe('g6-finished-naturally');
    }
  });
});
