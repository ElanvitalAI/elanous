import { seatTurnReasoningConfig } from '../../../seat/coordinator-reasoning.js';
import { getProviderForConfig } from '../../../llm.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SeatEntry } from '../../../seat-address/seat-address.js';
import type { UserConfig } from '../../../user-config/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const base = (extra: Record<string, unknown> = {}): UserConfig =>
  ({ llm: { provider: 'openrouter', model: 'openrouter/qwen/qwen3.6-flash', apiKey: 'test-key', ...extra } }) as UserConfig;

async function effort(cfg: UserConfig): Promise<string> {
  let body = '';
  await withRealProviderFakeFetchDevice([{ url: '/api/v1/chat/completions', method: 'POST', response: (req) => {
    body = req.body ?? '';
    return new Response('data: [DONE]\n\n', { status: 200 });
  } }], async () => {
    for await (const _ of getProviderForConfig(cfg).streamChat!([{ role: 'user', content: 'hello' }])) { /* consume */ }
  });
  const reasoning = (JSON.parse(body) as { reasoning?: { effort?: string } }).reasoning;
  return reasoning === undefined ? 'none' : (reasoning.effort ?? 'empty');
}

const seats: readonly SeatEntry[] = [
  { id: 'ELN-OP', title: 'ops', role: 'coordinator', reasoningLevel: 'medium' },
  { id: 'COORDINATOR-DEFAULT', title: 'default', role: 'coordinator' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-SEAT-REASONING-LEVEL-PER-SEAT',
  title: 'seat reasoning levels reach the provider wire without global override',
  async run(ctx) {
    const cfg = base({ reasoningLevel: 'high' });
    const cases = [
      { seat: 'ELN-OP', want: 'medium' },
      { seat: 'COORDINATOR-DEFAULT', want: 'high' },
    ] as const;
    const misses: string[] = [];
    for (const item of cases) {
      const got = await effort(seatTurnReasoningConfig(cfg, item.seat, seats));
      ctx.recorder.event('seat-reasoning-wire', { seat: item.seat, got, want: item.want });
      if (got !== item.want) misses.push(`seat=${item.seat}: expected ${item.want}; observed ${got}`);
    }
    if (cfg.llm.reasoningLevel !== 'high') misses.push(`input config mutated: expected high; observed ${cfg.llm.reasoningLevel ?? 'unset'}`);
    return misses.length > 0 ? simWorldFailure(misses.join(' | '), `${misses.length} promise checks failed`) : { ok: true };
  },
}];
