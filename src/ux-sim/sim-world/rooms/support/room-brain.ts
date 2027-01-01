// The scripted brain of a room scene. It can stop in the middle of its words or refuse, which the chat scenes' brain does not do.
export interface BrainAsk {
  readonly system: string; readonly said: string;
  /** The last thing a person or the program said, alone. */
  readonly line: string;
  /** The names of the tools it was given, and what the tools of this answer said so far. */
  readonly tools: readonly string[]; readonly results: readonly string[];
}
/** `say` = the answer · `then: 'hang'` = these words, and then nothing more until the reader goes · `refuse` = no answer. */
export type BrainWords = { readonly tool: string; readonly args: Record<string, unknown>; readonly say?: string } | { readonly say: string; readonly then?: 'hang' } | { readonly refuse: true };

/** Before each answer the program asks whether the question needs facts from outside. A real AI answers that in this form, and the answer that began
 *  beside it is shown (`inside`) or thrown away (`unsure`, `outside`). Other words are read as «unsure». */
const ROADS = {
  inside: { needsFreshFacts: false, needsCitations: false, localOnly: true },
  unsure: { needsFreshFacts: false, needsCitations: false, localOnly: false },
  outside: { needsFreshFacts: true, needsCitations: true, localOnly: false },
} as const;
export type Road = keyof typeof ROADS;

export function startRoomBrain(answer: (ask: BrainAsk) => BrainWords | Promise<BrainWords>, road: (request: string) => Road | Promise<Road> = () => 'inside'): { readonly baseUrl: string; readonly asks: BrainAsk[]; stop(): void } {
  const asks: BrainAsk[] = [];
  const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((p: { text?: string }) => p.text ?? '').join('') : '');
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 120,
    async fetch(req) {
      if (req.method !== 'POST') return Response.json({ data: [{ id: 'scripted' }] });
      const body = await req.json() as { messages: { role: string; content: unknown }[]; tools?: { function?: { name?: string } }[] };
      const of = (role: string): string => body.messages.filter((m) => m.role === role).map((m) => textOf(m.content)).join('\n');
      const ask = { system: `${of('system')}${of('developer')}`, said: of('user'),
        line: textOf(body.messages.filter((m) => m.role === 'user').at(-1)?.content), tools: (body.tools ?? []).map((t) => t.function?.name ?? ''),
        results: body.messages.filter((m) => m.role === 'tool').map((m) => textOf(m.content)) };
      asks.push(ask);
      const asksRoad = ask.tools.length === 0 && ask.said.includes('needsFreshFacts');
      const next: BrainWords = asksRoad ? { say: JSON.stringify({ route: { ...ROADS[await road(ask.said)], topic: 'general', reason: 'as written' }, questions: [] }) } : await answer(ask);
      if ('refuse' in next) return Response.json({ error: { message: 'the scripted brain says no' } }, { status: 400 });
      const chunk = (delta: unknown, finish: string | null): string => `data: ${JSON.stringify({ id: 'm', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      if ('tool' in next) {
        const call = { index: 0, id: `call-${asks.length}`, type: 'function', function: { name: next.tool, arguments: JSON.stringify(next.args) } };
        return new Response(`${chunk({ role: 'assistant', content: next.say ?? '', tool_calls: [call] }, null)}${chunk({}, 'tool_calls')}data: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }
      const first = chunk({ role: 'assistant', content: next.say }, null);
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ start(out) {
        out.enqueue(encoder.encode(first));
        if (next.then === 'hang') return;
        out.enqueue(encoder.encode(`${chunk({}, 'stop')}data: [DONE]\n\n`));
        out.close();
      } }), { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, asks, stop: () => { void server.stop(true); } };
}
