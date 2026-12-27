import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { installCodexOwnerTestWorld } from '../../../../test/fixtures/codex-owner-test-world.js';
import { makeOpenAICompatProvider, OpenAIProvider, PROVIDERS, type LLMOpts } from '../../../llm.js';
import { writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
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

type Row = { sent: number; failed?: number; duration?: number };
type Observations = { rows: Row[]; trimStart?: number; trimEnd?: number; completed?: number };

export async function replay(kind: keyof typeof expected, observed: Observations = { rows: [] }) {
  const size = kind === 'size';
  const trace: string[] = [];
  const provider = size ? PROVIDERS['openai-codex']! : makeOpenAICompatProvider('openai',
    OpenAIProvider.defaultModel, fixture.chat, { provider: 'openai', apiKey: 'synthetic' });
  let first = true;
  let failedAt: number | undefined;
  const opts: LLMOpts = {
    onRequestSent() {
      if (kind === 'retry' && failedAt !== undefined && Date.now() - failedAt >= fixture.minGapMs) trace.push('wait');
      const now = Date.now();
      const prior = observed.rows.at(-1);
      if (prior && prior.duration === undefined) prior.duration = now - prior.sent;
      observed.rows.push({ sent: now });
      trace.push('sent');
    },
    onRequestFailed() {
      failedAt = Date.now();
      const row = observed.rows.at(-1);
      if (row && row.duration === undefined) { row.failed = failedAt; row.duration = failedAt - row.sent; }
      trace.push('failed');
    },
    requestSizeGuard: {
      maxChars: fixture.maxChars, compactMessages: async () => null,
      async trimOldest(messages) {
        trace.push('trim');
        observed.trimStart = Date.now();
        await Bun.sleep(fixture.waitMs);
        observed.trimEnd = Date.now();
        trace.push('trimmed');
        return { messages: messages.slice(-1), reason: 'drop history', dropped: messages.length - 1 };
      },
    },
  };
  await withRealProviderFakeFetchDevice([{ url: 'https://chatgpt.com/backend-api/wham/usage', method: 'GET', response: () =>
    Response.json({ rate_limit: { primary_window: { used_percent: 10 } } }) },
  { url: size ? fixture.responses : fixture.chat, method: 'POST', response() {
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
    const priorAccount = process.env.ELANOUS_CODEX_ACCOUNT;
    const priorHome = process.env.ELANOUS_CODEX_ACCOUNT_HOME;
    if (size) {
      process.env.ELANOUS_CODEX_ACCOUNT = 'team';
      process.env.ELANOUS_CODEX_ACCOUNT_HOME = join(root, 'team');
      writeQuotaSignal(undefined, 10, process.env.ELANOUS_CODEX_ACCOUNT_HOME);
      const path = process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH!;
      const mirror = JSON.parse(readFileSync(path, 'utf8'));
      mirror.providers['openai-codex:team'] = { ...mirror.providers['openai-codex'], codexHome: process.env.ELANOUS_CODEX_ACCOUNT_HOME };
      writeFileSync(path, JSON.stringify(mirror), { mode: 0o600 });
    }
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
      if (priorAccount === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT;
      else process.env.ELANOUS_CODEX_ACCOUNT = priorAccount;
      if (priorHome === undefined) delete process.env.ELANOUS_CODEX_ACCOUNT_HOME;
      else process.env.ELANOUS_CODEX_ACCOUNT_HOME = priorHome;
      rmSync(root, { recursive: true, force: true });
    }
  });
  observed.completed = Date.now();
  const last = observed.rows.at(-1);
  if (last && last.duration === undefined) last.duration = observed.completed - last.sent;
  return trace;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LLM-REQUEST-BOUNDARY-HOOK',
  title: 'One request per send across refusal, backoff and length continuation',
  async run(ctx) {
    for (const kind of Object.keys(expected) as (keyof typeof expected)[]) {
      const observed: Observations = { rows: [] };
      const trace = await replay(kind, observed);
      ctx.recorder.event(kind, { trace, ...observed });
      const statuses = observed.rows.map(row => row.failed === undefined ? 'sent' : 'sent/failed');
      const wanted = kind === 'terminal' ? ['sent', 'sent/failed']
        : kind === 'length' ? ['sent', 'sent'] : ['sent/failed', 'sent'];
      if (statuses.join() !== wanted.join()) return { ok: false, reason: `${kind} request records`, diff: `expected ${wanted.join(',')}; observed ${statuses.join(',')}` };
      if (trace.join() !== expected[kind].join()) return { ok: false, reason: kind, diff: trace.join() };
      if (kind === 'size' || kind === 'retry') {
        const [first, second] = observed.rows;
        const gap = second.sent - first.failed!;
        const outside = kind === 'size'
          ? observed.trimStart !== undefined && observed.trimEnd !== undefined
            && observed.trimStart >= first.failed! && observed.trimEnd <= second.sent
            && observed.trimEnd - observed.trimStart >= fixture.minGapMs
          : gap >= fixture.minGapMs;
        if (!outside || first.duration !== first.failed! - first.sent
          || second.duration !== observed.completed! - second.sent
          || first.duration! + gap + second.duration! !== observed.completed! - first.sent) {
          return { ok: false, reason: `${kind} request duration`, diff: `expected request durations to exclude ${kind === 'size' ? 'compression' : 'retry wait'} of at least ${fixture.minGapMs}ms; observed ${JSON.stringify(observed)}` };
        }
      }
    }
    return { ok: true };
  },
}];
