// BRAIN-SUPPLY-RECEIPT — the live port: seed = the env names a body's brain rides (workdir allowlist) · ping = ONE real call on that
// brain that must reach a tool call (a text-only answer is not supply — 12-09: 89 capsule children answered text, called nothing).
import { livePayerCurve } from '../resource-facts/llm-mix.js';
import { debug } from '../../debug/log.js';
import { catalogRoute, loadLlmCatalog, resolveCatalog, type LlmCatalog } from '../resource-facts/llm-catalog.js';
import type { BrainEntry, BrainSupplyPort, PingResult } from './index.js';

const PING_TOOL = 'supply_ping';

export function seedBrainEnv(brain: BrainEntry): Record<string, string> {
  return { ELANOUS_LLM_MODEL: brain.model, ...(brain.provider ? { ELANOUS_LLM_PROVIDER: brain.provider } : {}) };
}

export async function pingBrainTool(brain: BrainEntry, timeoutMs: number): Promise<PingResult> {
  const llm = await import('../../llm.js');
  const provider = brain.provider ? llm.PROVIDERS[brain.provider] : llm.getProvider(brain.model);
  if (!provider?.streamChat) return { ok: false, toolCalls: 0, reason: `no tool-calling provider for ${brain.provider ?? brain.model}` };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let toolCalls = 0;
  try {
    const tools = [{ name: PING_TOOL, description: 'Supply check: call this once with ok=true.', parameters: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] } }];
    for await (const ev of provider.streamChat([{ role: 'user', content: `Call the tool ${PING_TOOL} exactly once with {"ok": true}. Do not answer in text.` }], { tools, model: brain.model, signal: ac.signal } as never)) {
      if ((ev as { type?: string }).type === 'tool_call') { toolCalls += 1; break; }
    }
    return toolCalls > 0 ? { ok: true, toolCalls } : { ok: true, toolCalls: 0, reason: 'tool calls 0 — the brain answered but never called a tool' };
  } catch (e) {
    return { ok: false, toolCalls, reason: ac.signal.aborted ? `ping timed out after ${Math.round(timeoutMs / 1000)}s` : (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  } finally {
    clearTimeout(timer);
    debug.log('brain-supply', 'ping', { model: brain.model, provider: brain.provider ?? null, toolCalls });
  }
}

const ACP_PROVIDERS = new Set(['agy', 'claude']);

/** A ladder / requisition name → a brain: an LLM catalog route (the one place a model id lives) or an ACP ref («agy:<model>» ·
 *  «claude:<model>» — the vendor CLI's own subscription sign-in). An ACP route rides as its ACP ref; any other route rides as the
 *  catalog model id on the route's provider. */
export function resolveBrain(name: string, catalog: LlmCatalog = loadLlmCatalog()): BrainEntry | null {
  const acp = /^(agy|claude):(.+)$/u.exec(name);
  if (acp) return { name, model: name, billing: 'subscription' };
  let route;
  try { route = catalogRoute(name, catalog); } catch {
    // FLEET-REPAIR-NO-COMMIT (12-19: `fleet batch --brain gpt-6.1-terra` silently became gemini — a model id is not a route, the
    // resolver answered null and the ladder took over): a catalog model id or alias rides its first subscription route.
    const hit = resolveCatalog(name, catalog);
    const sub = hit && (hit.kind === 'model' || hit.kind === 'alias') ? hit.model.routes.find((r) => r.billing === 'subscription') : undefined;
    return sub ? resolveBrain(sub.name, catalog) : null;
  }
  if (route.channel === 'acp' && ACP_PROVIDERS.has(route.provider)) return { name, model: `${route.provider}:${route.modelId}`, billing: route.billing };
  return { name, model: route.model, provider: route.provider, billing: route.billing, ...(route.account ? { account: route.account } : {}) };
}

export function liveBrainSupplyPort(payerCurve = livePayerCurve): BrainSupplyPort {
  const catalog = loadLlmCatalog();
  return { payerCurve, resolve: (name) => resolveBrain(name, catalog), seed: seedBrainEnv, ping: (brain, _env, timeoutMs) => pingBrainTool(brain, timeoutMs), now: () => Date.now() };
}
