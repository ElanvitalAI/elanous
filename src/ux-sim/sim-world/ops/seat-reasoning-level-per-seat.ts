import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { getProviderForConfig } from '../../../llm.js';
import { seatTurnReasoningConfig } from '../../../seat/coordinator-reasoning.js';
import type { UserConfig } from '../../../user-config/types.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SEAT-REASONING-LEVEL-PER-SEAT',
    title: 'Seat reasoning stays isolated across interleaved LLM requests',
    async run(ctx) {
      const shared = { llm: { provider: 'openrouter', model: 'openrouter/qwen/qwen3.6-flash', apiKey: 'test-key' } } as UserConfig;
      const seats = [
        { id: 'OP', title: 'ops', role: 'coordinator', reasoningLevel: 'medium' },
        { id: 'HAND', title: 'hand', reasoningLevel: 'low' },
        { id: 'EMPTY', title: 'empty', role: 'coordinator', reasoningLevel: '' },
      ];
      // Resolve all turns before dispatch so a shared mutable result also fails.
      const turns = ['OP', 'HAND', 'EMPTY', 'OP'].map(seat => seatTurnReasoningConfig(shared, seat, seats));
      const observed: string[] = [];
      await withRealProviderFakeFetchDevice([{
        url: '/api/v1/chat/completions', method: 'POST', response(req) {
          const body = JSON.parse(req.body ?? '');
          const event = { turn: body.messages.at(-1).content, effort: body.reasoning?.effort };
          appendFileSync(join(ctx.universeRoot, 'requests.jsonl'), JSON.stringify(event) + '\n');
          ctx.recorder.event('seat-request', event);
          observed.push(`${event.turn}=${event.effort}`);
          return new Response('data: [DONE]\n\n', { status: 200 });
        },
      }], async () => {
        await Promise.all(turns.map(async (cfg, i) => {
          const messages = [{ role: 'user' as const, content: `turn-${i}` }];
          for await (const _ of getProviderForConfig(cfg).streamChat!(messages)) { /* drain */ }
        }));
      });
      const expected = 'turn-0=medium,turn-1=low,turn-2=high,turn-3=medium';
      if (observed.sort().join(',') !== expected || shared.llm.reasoningLevel !== undefined) {
        return simWorldFailure(`wire=${observed.join(',')} shared=${shared.llm.reasoningLevel}`, `expected ${expected} and unchanged shared config`);
      }
      return { ok: true };
    },
  },
];
