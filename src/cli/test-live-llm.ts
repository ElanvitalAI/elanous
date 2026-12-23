import { join } from 'node:path';
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../llm/types.js';
import type { SubscriptionFallbackStep } from '../llm/acp-llm/subscription-fallback.js';
import { estimateMessagesTokens, estimateTokens } from '../tokens.js';

export const testLiveOption = { flag: '--test-live-llm', env: 'ELANOUS_TEST_LIVE_LLM' };

export function testLiveRequested(): boolean {
  const end = process.argv.indexOf('--');
  return process.env[testLiveOption.env] === '1'
    || process.argv.slice(2, end < 0 ? undefined : end).includes(testLiveOption.flag);
}

type Limits = { maxCalls: number; maxTokens: number; maxWallMs: number };
export function liveLimits(policy: Limits & { ceilings: Limits }): Limits {
  function limit(key: keyof Limits) {
    const value = policy?.[key], ceiling = policy?.ceilings?.[key];
    if (!Number.isFinite(value) || !Number.isSafeInteger(ceiling) || ceiling < 1)
      throw new Error('test-live-llm-invalid-policy: ' + key);
    return Math.max(1, Math.min(ceiling, Math.floor(value)));
  }
  return { maxCalls: limit('maxCalls'), maxTokens: limit('maxTokens'), maxWallMs: limit('maxWallMs') };
}

type Resolve = (step: SubscriptionFallbackStep) => LLMProvider | undefined;
export interface TestLiveFixture {
  resolve: Resolve;
  limits?: Limits;
}
let run: LiveRun | undefined;
export function configureTestLive(kind: string, fixture?: TestLiveFixture) {
  run = undefined;
  if (!testLiveRequested()) return;
  if (kind !== 'test') throw new Error('test-live-llm-requires-test-universe');
  const end = process.argv.indexOf('--');
  process.argv = process.argv.filter((arg, i) => i < 2 || (end >= 0 && i >= end) || arg !== testLiveOption.flag);
  delete process.env[testLiveOption.env];
  const { readFileSync } = require('node:fs') as typeof import('node:fs');
  const { parse } = require('yaml') as typeof import('yaml');
  // Every light CLI route loads this file: the operating-value reader brings the world ledger with it, so it loads only here.
  const { policiesDir } = require('../kit/ops-values/reader.js') as typeof import('../kit/ops-values/reader.js');
  const policy = parse(readFileSync(join(policiesDir(), 'test-live-llm.yaml'), 'utf8'));
  run = new LiveRun(liveLimits({ ...policy, ...fixture?.limits }), fixture?.resolve);
}

export function isolatedBrain(fake: LLMProvider, resolve: Resolve): LLMProvider {
  if (!run) return fake;
  if (run.provider) return run.provider;
  const { liveSubscriptionFallback } = require('../llm/acp-llm/subscription-fallback.js') as typeof import('../llm/acp-llm/subscription-fallback.js');
  for (const step of liveSubscriptionFallback().steps) {
    const provider = (run.fixture ?? resolve)(step);
    if (provider?.streamChat) return run.bind(provider, step.model);
  }
  throw new Error('test-live-llm-no-subscription');
}

export function isTestLiveProvider(provider: LLMProvider) {
  return run?.provider === provider;
}

class LiveRun {
  readonly started = performance.now();
  calls = 0;
  tokens = 0;
  busy = false;
  provider?: LLMProvider;
  stopped?: Error;
  constructor(readonly limits: Limits, readonly fixture?: Resolve) {}

  elapsed() { return Math.floor(performance.now() - this.started); }

  stop(reason: string): never {
    if (!this.stopped) {
      const receipt = { reason, calls: this.calls, tokens: this.tokens, wallMs: this.elapsed() };
      this.stopped = Object.assign(new Error(reason), { receipt });
      console.error('[test-live-llm]', JSON.stringify(receipt));
    }
    throw this.stopped;
  }

  bind(source: LLMProvider, model: string): LLMProvider {
    const streamChat = this.stream.bind(this, source, model);
    this.provider = {
      name: source.name, defaultModel: model, available: () => source.available(), streamChat,
      steersInPlace: source.steersInPlace?.bind(source),
      async *chat(messages, opts) {
        for await (const event of streamChat(messages, opts)) if (event.type === 'text') yield event.delta;
      },
    };
    return this.provider;
  }

  async *stream(source: LLMProvider, model: string, messages: LLMMessage[], opts: LLMOpts = {}): AsyncGenerator<LLMStreamEvent> {
    if (this.stopped) throw this.stopped;
    if (run !== this) throw new Error('test-live-llm-expired-run');
    const { maxCalls, maxTokens, maxWallMs } = this.limits;
    const remaining = maxWallMs - this.elapsed();
    if (remaining <= 0) this.stop('max-wall-time');
    // Only one request may reserve the remaining tokens at a time.
    if (this.busy) throw new Error('test-live-llm-concurrent-call');
    if (this.calls >= maxCalls) this.stop('max-calls');
    const before = this.tokens;
    const input = estimateMessagesTokens(messages) + (opts.tools ? estimateTokens(JSON.stringify(opts.tools)) : 0);
    const allowance = maxTokens - before - input;
    if (allowance <= 0) this.stop('max-tokens');
    const controller = new AbortController();
    const signal = opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal;
    signal.throwIfAborted();
    const timer = setTimeout(() => controller.abort(), remaining);
    this.busy = true;
    this.calls++;
    this.tokens += input;
    let iterator: AsyncGenerator<LLMStreamEvent> | undefined;
    let output = 0;
    let measuredInput: number | undefined, measuredOutput: number | undefined;
    let cached = 0;
    try {
      iterator = source.streamChat!(messages, {
        ...opts, model, signal, subscriptionOnly: true, maxTokensExplicit: true,
        maxTokens: Math.min(allowance, opts.maxTokens ?? allowance),
      });
      while (true) {
        signal.throwIfAborted();
        let abort!: () => void;
        const cancelled = new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener('abort', abort, { once: true });
        });
        const next = await Promise.race([iterator.next(), cancelled])
          .finally(() => signal.removeEventListener('abort', abort));
        if (this.elapsed() >= maxWallMs) this.stop('max-wall-time');
        if (next.done) break;
        const event = next.value;
        if (event.type === 'usage') {
          const usage = event.usage;
          if (usage.inputTokens !== undefined) measuredInput = (measuredInput ?? 0) + usage.inputTokens;
          if (usage.outputTokens !== undefined) measuredOutput = (measuredOutput ?? 0) + usage.outputTokens;
          cached += (usage.cacheReadInputTokens ?? 0) + (usage.cacheCreationInputTokens ?? 0);
          this.tokens = before + (measuredInput ?? input) + cached + (measuredOutput ?? output);
        } else if ('delta' in event || event.type === 'tool_call') {
          output += estimateTokens('delta' in event ? event.delta : JSON.stringify(event));
          this.tokens = Math.max(this.tokens, before + input + output);
        }
        if (!Number.isSafeInteger(this.tokens) || this.tokens < before || this.tokens >= maxTokens) this.stop('max-tokens');
        yield event;
      }
    } catch (error) {
      if (controller.signal.aborted) this.stop('max-wall-time');
      throw error;
    } finally {
      clearTimeout(timer);
      controller.abort();
      void iterator?.return(undefined).catch(() => {});
      this.busy = false;
    }
  }
}
export function testLiveActive() { return run !== undefined; }
