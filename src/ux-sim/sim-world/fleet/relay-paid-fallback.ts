// RELAY-PAID-FALLBACK. S: a relayed turn that fails goes to a fallback brain, and that brain may cost credits. Q: does it obey the same switch as
// every other fallback, and does the receipt name who really answered? A: yes; the client below is the shipped one, HQ's relay and the brains are
// synthetic. Observation: the `fallback` row says paid or refused. Decision: llm/accounts.yaml fallback_credits. Recovery: a named failure.
import { makeHqRelayProvider } from '../../../llm/brain-relay/client.js';
import type { LLMProvider } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export async function paidScene(provider: string, mayPay: boolean) {
  let asked = 0; const resolved: string[] = [], rows: Record<string, unknown>[] = [];
  const brain = { name: provider, defaultModel: 'synthetic', available: () => true, async *chat() { asked++; yield 'answer'; } } as unknown as LLMProvider;
  const relay = makeHqRelayProvider('agy', { url: () => 'http://127.0.0.1:9', token: () => 'synthetic', capsuleBase: () => 'sim', mayPay: () => mayPay,
    fetch: (async () => new Response(JSON.stringify({ code: 'quota', error: 'quota' }), { status: 429 })) as unknown as typeof fetch,
    fallback: async () => ({ provider: brain, model: 'synthetic' }), log: (event: string, data: Record<string, unknown>) => { if (event === 'fallback') rows.push(data); } } as never);
  let text = '', failed = false;
  try { for await (const e of relay.streamChat!([{ role: 'user', content: 'go' }], { onResolvedProvider: (p: string) => { resolved.push(p); } } as never)) if (e.type === 'text') text += e.delta; }
  catch { failed = true; }
  return { asked, failed, text, answeredBy: resolved.at(-1) ?? null, paid: rows.at(-1)?.paid, refused: !!rows.at(-1)?.refused };
}

const CASES = {
  ALLOWED: { title: 'Paying allowed: the paid brain answers, and the row and the receipt say so', provider: 'openrouter', mayPay: true, want: { asked: 1, failed: false, text: 'answer', answeredBy: 'openrouter', paid: true, refused: false } },
  CLOSED: { title: 'Paying switched off: no paid turn, the failure is named', provider: 'openrouter', mayPay: false, want: { asked: 0, failed: true, text: '', answeredBy: null, paid: true, refused: true } },
  SUBSCRIPTION: { title: 'Another subscription answers whatever the switch says', provider: 'glm', mayPay: false, want: { asked: 1, failed: false, text: 'answer', answeredBy: 'glm', paid: false, refused: false } },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([key, c]) => ({ id: `RELAY-PAID-FALLBACK-${key}`, title: c.title,
  async run() {
    const r = await paidScene(c.provider, c.mayPay);
    return JSON.stringify(r) === JSON.stringify(c.want) ? { ok: true as const } : { ok: false as const, reason: 'the relay spent credits against the switch, or hid who answered', diff: JSON.stringify({ r, want: c.want }) };
  } }));
