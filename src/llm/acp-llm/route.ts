// ACP-NATIVE-LLM — the cheap entry `getProvider` uses for `agy:…` / `claude:…`
// model refs. It loads nothing heavy: the provider body (ACP client, pool) is
// imported on the first call, so the `llm.ts` import graph does not grow.
//
// ACP-LLM-PR3-TUI-ROUTE — one rule: an `agy:`/`claude:` model ref is a route.
// Whatever provider a session or config names, the ref wins (llm.ts
// `getProviderForConfig[Async]` reads the configured model too), the turn runs
// on the vendor's ACP CLI, and it never falls back to an HTTP provider
// (`isAcpRouteName` pins the fallback chain). The provider returned here
// carries the full ref as `defaultModel`, so a caller that pins the provider
// without a model (core turn `initialProvider`) still asks for that model.
import type { LLMMessage, LLMOpts, LLMProvider, LLMStreamEvent } from '../../llm.js';
import { llmObserveAttempt } from '../../session-runtime/llm-call-gateway.js';
import { debug } from '../../debug/log.js';
import { insideWriteWall } from '../../agent/write-wall.js';
import { ACP_LLM_BACKENDS, acpBackendInstalled, parseAcpModelRef, type AcpLlmBackendId } from './backends.js';

type ProviderModule = typeof import('./provider.js');
let loaded: ProviderModule | null = null;
const load = async (): Promise<ProviderModule> => (loaded ??= await import('./provider.js'));

/** The real provider per backend — one pool per backend however many refs name it. */
const inners = new Map<AcpLlmBackendId, LLMProvider>();
const realProvider = async (backend: AcpLlmBackendId): Promise<LLMProvider> => {
  let inner = inners.get(backend);
  if (!inner) { inner = (await load()).makeAcpLlmProvider(backend); inners.set(backend, inner); }
  return inner;
};

/** Per ref (`agy:gemini-4-neon-high`) — only `defaultModel` differs between refs of one backend. */
const cache = new Map<string, LLMProvider>();

/** True for a provider name this module hands out (`acp:agy` · `acp:claude`). */
export function isAcpRouteName(name: string | undefined): boolean {
  return typeof name === 'string' && name.startsWith('acp:');
}

/** Said when such a brain is passed over inside a maker's write boundary. */
export function outsideProgramSkipLine(name: string): string {
  const backend = name.startsWith('acp:') ? name.slice('acp:'.length) : name;
  return `${ACP_LLM_BACKENDS[backend as AcpLlmBackendId]?.product ?? backend} was skipped: it is a separate program that keeps its own sign-in, and this step may not write there.`;
}

function lazyProvider(backend: AcpLlmBackendId, ref: string): LLMProvider {
  const profile = ACP_LLM_BACKENDS[backend];
  const name = `acp:${backend}`;
  async function* streamChat(messages: LLMMessage[], opts?: LLMOpts): AsyncGenerator<LLMStreamEvent, void, unknown> {
    if (insideWriteWall()) throw new Error(outsideProgramSkipLine(name));
    // A model name of another family (a tier default picked for the config's provider) is not this route's model.
    const model = parseAcpModelRef(opts?.model)?.backend === backend ? opts!.model! : ref;
    // `llm.call attempt` row before the CLI is asked — the same ledger HTTP providers write (billing = subscription).
    const inner = await llmObserveAttempt({ provider: name, model, billing: 'subscription' }, () => realProvider(backend));
    yield* inner.streamChat!(messages, { ...opts, model });
  }
  return {
    name,
    defaultModel: ref,
    // Before the first call only «installed?» is known; after it, cool-down is included.
    available: () => !insideWriteWall() && (inners.get(backend)?.available() ?? acpBackendInstalled(profile)),
    // PR 2 steering: urgent input is injected into the running answer instead of cutting the stream.
    steersInPlace: () => inners.get(backend)?.steersInPlace?.() ?? false,
    streamChat,
    async *chat(messages, opts) {
      for await (const event of streamChat(messages, opts)) if (event.type === 'text') yield event.delta;
    },
  };
}

/** The provider for an ACP model ref, or null when `model` is not one (`agy:gemini-4-neon-high` · `claude:claude-opus-5-5` · `agy:`). */
export function acpLlmProviderForModel(model: string | undefined): LLMProvider | null {
  // HQ-ACP-RELAY — `hq:<backend>` = this capsule's brain is HQ's session for that backend (tools still run here). Same rule as an
  //   ACP ref: the ref is the route, whatever provider the session names (the relay client falls back by itself).
  if (typeof model === 'string' && /^hq:[a-z][a-z0-9-]{0,31}$/.test(model)) {
    let relay = cache.get(model);
    if (!relay) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      relay = (require('../brain-relay/client.js') as typeof import('../brain-relay/client.js')).makeHqRelayProvider(model.slice(3));
      cache.set(model, relay);
    }
    return relay;
  }
  const ref = parseAcpModelRef(model);
  if (!ref) return null;
  const key = `${ref.backend}:${ref.model ?? ''}`;
  let provider = cache.get(key);
  if (!provider) { provider = lazyProvider(ref.backend, key); cache.set(key, provider); }
  return provider;
}

/** @internal test seam — the real provider a backend's refs use (a fake-pool provider in tests). */
export function _setAcpLlmInnerProviderForTest(backend: AcpLlmBackendId, inner: LLMProvider | null): void {
  if (inner) inners.set(backend, inner); else inners.delete(backend);
}

/** ACP-PARITY-WARM-POOL — a session whose brain is an ACP ref (`agy:…`/`claude:…`) starts that backend's worker
 *  in the background (spawn + initialize) so its first turn does not pay the cold start. Never blocks, never throws:
 *  a failure is logged (`llm.acp pool-warm`) and the first real call starts a worker as usual.
 *  Returns whether a warm-up was asked for (false: not an ACP ref, or the CLI is not installed). */
export function prewarmAcpBrain(model: string | undefined): boolean {
  const ref = parseAcpModelRef(model);
  if (!ref || insideWriteWall() || !acpBackendInstalled(ACP_LLM_BACKENDS[ref.backend])) return false;
  void load()
    .then((m) => m.acpLlmPoolFor(ref.backend).warm())
    .catch((error) => { debug.log('llm.acp', 'pool-warm', { backend: ref.backend, ok: false, message: (error as Error)?.message ?? String(error) }, { level: 'warn' }); });
  return true;
}

/** ACP-PARITY-WARM-POOL — stop every ACP worker this process started and wait until each is gone.
 *  Nothing to do when no ACP call or warm-up ever ran (the provider module was never loaded). */
export async function disposeAcpBrainPools(): Promise<void> {
  if (loaded) await loaded.disposeAcpLlmPools();
}
