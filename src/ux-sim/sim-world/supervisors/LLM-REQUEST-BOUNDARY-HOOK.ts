import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { installCodexOwnerTestWorld } from '../../../../test/fixtures/codex-owner-test-world.js';
import { makeOpenAICompatProvider, OpenAIProvider, PROVIDERS, type LLMOpts } from '../../../llm.js';
import { withRealProviderFakeFetchDevice } from '../../fake-fetch.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = parse(readFileSync(new URL('../../worlds/packs/supervisors/LLM-REQUEST-BOUNDARY-HOOK.yaml', import.meta.url), 'utf8'));
export const expected = {
  size: ['sent', 'wire', 'failed', 'trim', 'trimmed', 'sent', 'wire', 'answer'],
  retry: ['sent', 'wire', 'failed', 'wait', 'sent', 'wire', 'answer'],
  length: ['sent', 'wire', 'part', 'sent', 'wire', 'answer'],
  terminal: ['sent', 'wire', 'part', 'sent', 'wire', 'failed', 'rejected'],
};
const sse = (event: unknown) => new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
  headers: { 'content-type': 'text/event-stream' },
});

export async function replay(kind: keyof typeof expected) {
  const size = kind === 'size';
  const trace: string[] = [];
  const provider = size ? PROVIDERS['openai-codex']! : makeOpenAICompatProvider('openai',
    OpenAIProvider.defaultModel, fixture.chat, { provider: 'openai', apiKey: 'synthetic' });
  let first = true;
  let failedAt: number | undefined;
  const opts: LLMOpts = {
    onRequestSent() {
      if (kind === 'retry' && failedAt !== undefined && Date.now() - failedAt >= fixture.minGapMs) trace.push('wait');
      trace.push('sent');
    },
    onRequestFailed() { failedAt = Date.now(); trace.push('failed'); },
    requestSizeGuard: {
      maxChars: fixture.maxChars, compactMessages: async () => null,
      async trimOldest(messages) {
        trace.push('trim');
        await Bun.sleep(fixture.waitMs);
        trace.push('trimmed');
        return { messages: messages.slice(-1), reason: 'drop history', dropped: messages.length - 1 };
      },
    },
  };
  await withRealProviderFakeFetchDevice([{ url: size ? fixture.responses : fixture.chat, method: 'POST', response() {
    trace.push('wire');
    const initial = first;
    first = false;
    if (size) return sse(initial
      ? { type: 'error', error: { code: 'context_length_exceeded', message: 'Your input exceeds the context window of this model.' } }
      : { type: 'response.output_text.delta', delta: 'answer' });
    if (initial && kind === 'retry') return new Response('busy', {
      status: fixture.retryStatus, headers: { 'retry-after-ms': String(fixture.waitMs) },
    });
    if (!initial && kind === 'terminal') return new Response('denied', { status: fixture.terminalStatus });
    return sse({ choices: [{ delta: { content: initial ? 'part' : 'answer' }, finish_reason: initial ? 'length' : 'stop' }] });
  } }], async () => {
    const root = mkdtempSync(join(tmpdir(), 'boundary-'));
    const restore = size ? installCodexOwnerTestWorld(root, 'mirror') : undefined;
    try {
      for await (const event of provider.streamChat!([{ role: 'user', content: 'old history' },
        { role: 'assistant', content: 'previous' }, { role: 'user', content: 'next' }], opts)) {
        if (event.type === 'text') trace.push(event.delta);
      }
    } catch (error) {
      if (kind !== 'terminal' || (error as { status?: number }).status !== fixture.terminalStatus) throw error;
      trace.push('rejected');
    } finally {
      restore?.();
      rmSync(root, { recursive: true, force: true });
    }
  });
  return trace;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LLM-REQUEST-BOUNDARY-HOOK',
  title: 'One request per send across refusal, backoff and length continuation',
  async run(ctx) {
    for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
      const trace = await replay(kind);
      ctx.recorder.event(kind, { trace });
      if (trace.join() !== expected[kind].join()) return { ok: false, reason: kind, diff: trace.join() };
    }
    return { ok: true };
  },
}];
