// GOAL-SEAT-REASONING-LEVEL-PER-SEAT-PROOF — the seat ledger's `reasoningLevel` cell reaches the provider wire through the
// REAL turn door (seatTurnReasoningConfig → getProviderForConfig.streamChat). Only the network is faked (fake-fetch device);
// the ledger rows are synthetic events. Literal expectations only · E1 boundaries · no shadow mode (no re-implementation of the
// mapping here: every verdict is read off the bytes the real provider sent).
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
    body = req.body ?? ''; return new Response('data: [DONE]\n\n', { status: 200 });
  } }], async () => {
    for await (const _ of getProviderForConfig(cfg).streamChat!([{ role: 'user', content: 'hello' }])) { /* consume */ }
  });
  const reasoning = (JSON.parse(body) as { reasoning?: { effort?: string } }).reasoning;
  return reasoning === undefined ? 'none' : (reasoning.effort ?? 'empty');
}

const ledger: readonly SeatEntry[] = [
  { id: 'OP', title: 'coo', role: 'coordinator' },                       // coordinator, no cell → legacy high
  { id: 'OPL', title: 'coo-low', role: 'coordinator', reasoningLevel: 'low' }, // cell beats legacy high
  { id: 'H-LOW', title: 'h1', reasoningLevel: 'low' },
  { id: 'H-HIGH', title: 'h2', reasoningLevel: 'high' },
  { id: 'H-OFF', title: 'h3', reasoningLevel: 'off' },                  // lower edge
  { id: 'H-MAX', title: 'h4', reasoningLevel: 'max' },                  // outside the enum → ignored
  { id: 'H-EMPTY', title: 'h5', reasoningLevel: '' },                   // empty cell → ignored
  { id: 'H-PLAIN', title: 'h6' },                                       // no cell → provider default
];

type Event = { readonly name: string; readonly seat: string | null; readonly cfg?: UserConfig; readonly want: string };
const events: readonly Event[] = [
  { name: 'cell low on a hand', seat: 'H-LOW', want: 'low' },
  { name: 'cell high on a hand', seat: 'H-HIGH', want: 'high' },
  { name: 'cell off → reasoning omitted (lower edge)', seat: 'H-OFF', want: 'none' },
  { name: 'cell max is outside the enum → provider default', seat: 'H-MAX', want: 'medium' },
  { name: 'empty cell → provider default', seat: 'H-EMPTY', want: 'medium' },
  { name: 'no cell → provider default', seat: 'H-PLAIN', want: 'medium' },
  { name: 'coordinator without cell keeps legacy high', seat: 'OP', want: 'high' },
  { name: 'coordinator cell low beats legacy high', seat: 'OPL', want: 'low' },
  { name: 'seat id match is case-insensitive', seat: 'h-low', want: 'low' },
  { name: 'unregistered seat → provider default', seat: 'GHOST', want: 'medium' },
  { name: 'not a seat (null) → provider default', seat: null, want: 'medium' },
  { name: 'explicit llm.reasoningLevel beats the cell', seat: 'H-LOW', cfg: base({ reasoningLevel: 'xhigh' }), want: 'high' /* xhigh clamps to high on non-DeepSeek wire */ },
  { name: 'explicit llm.reasoningLevel off beats the cell', seat: 'H-HIGH', cfg: base({ reasoningLevel: 'off' }), want: 'none' },
  { name: 'explicit codexReasoning beats the cell', seat: 'H-HIGH', cfg: base({ codexReasoning: { effort: 'low' } }), want: 'medium' },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SEAT-REASONING-LEVEL-PER-SEAT-PROOF',
    title: 'per-seat llm.reasoningLevel ledger field reaches the wire via real entry',
    async run(ctx) {
      const misses: string[] = [];
      for (const e of events) {
        const cfg = e.cfg ?? base();
        const got = await effort(seatTurnReasoningConfig(cfg, e.seat, ledger));
        ctx.recorder.event('seat-reasoning', { name: e.name, seat: e.seat, got, want: e.want });
        if (got !== e.want) misses.push(`${e.name}: seat=${e.seat} got=${got} want=${e.want}`);
        if (e.cfg === undefined && cfg.llm.reasoningLevel !== undefined) misses.push(`${e.name}: input config mutated`);
      }
      if (misses.length > 0) return simWorldFailure(misses.join(' | '), `${misses.length} of ${events.length} events off`);
      return { ok: true };
    },
  },
];
