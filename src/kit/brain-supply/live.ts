// BRAIN-SUPPLY-RECEIPT — the live port: seed = the env names a body's brain rides (workdir allowlist) · ping = ONE real call on that
// brain that must reach a tool call (a text-only answer is not supply — 12-09: 89 capsule children answered text, called nothing).
import { livePayerCurve, livePoolFactor } from '../resource-facts/llm-mix.js';
import { debug } from '../../debug/log.js';
import { routePayerKey, catalogRoute, loadLlmCatalog, resolveCatalog, type CatalogRoute, type LlmCatalog } from '../resource-facts/llm-catalog.js';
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

const acpBrain = (name: string, modelId: string, billing: string, route: CatalogRoute): BrainEntry =>
  ({ name, model: `${route.provider}:${modelId}`, billing, ...(route.pool ? { poolKey: routePayerKey(route) } : {}) });

/** A ladder / requisition name → a brain: an LLM catalog route (the one place a model id lives) or an ACP ref («agy:<model>» ·
 *  «claude:<model>» — the vendor CLI's own subscription sign-in; <model> = its model id, a catalog model or a route name). An ACP route rides as its ACP ref; any other route rides as the
 *  catalog model id on the route's provider. */
export function resolveBrain(name: string, catalog: LlmCatalog = loadLlmCatalog()): BrainEntry | null {
  const acp = /^(agy|claude):(.+)$/u.exec(name);
  if (acp) {
    const [, provider, id] = acp as unknown as [string, string, string];
    const routes = catalog.models.flatMap(m => m.routes).filter(r => r.provider === provider);
    const exact = routes.find(r => r.modelId === id);
    if (exact) return acpBrain(name, id, 'subscription', exact);
    // FLEET-BRAIN-ROUTE-REF-RESOLVE (12-22: «agy:gemini-acp-medium» refused, every capsule chain scene red at S1): the part after
    // the provider may be the provider's own route — it rides as that route's model id, never as the raw route name.
    const hit = resolveCatalog(id, catalog);
    if (hit?.route?.provider === provider) return acpBrain(name, hit.route.modelId, hit.route.billing, hit.route);
    if (!routes.some(r => r.pool)) return { name, model: name, billing: 'subscription' };
    const own = hit && !hit.route ? hit.model.routes.find(r => r.provider === provider && r.billing === 'subscription') : undefined;
    if (own) return acpBrain(name, own.modelId, own.billing, own);
    // Preserve ad-hoc ACP model IDs without inventing a pool. Known foreign
    // catalog names are not valid routes for this provider.
    if (hit || routes.some(r => r.pool === id)) return null;
    return { name, model: name, billing: 'subscription' };
  }
  let route;
  try { route = catalogRoute(name, catalog); } catch {
    // FLEET-REPAIR-NO-COMMIT (12-19: `fleet batch --brain gpt-6.1-terra` silently became gemini — a model id is not a route, the
    // resolver answered null and the ladder took over): a catalog model id or alias rides its first subscription route.
    const hit = resolveCatalog(name, catalog);
    const sub = hit && (hit.kind === 'model' || hit.kind === 'alias') ? hit.model.routes.find((r) => r.billing === 'subscription') : undefined;
    return sub ? resolveBrain(sub.name, catalog) : null;
  }
  if (route.channel === 'acp' && ACP_PROVIDERS.has(route.provider)) return acpBrain(name, route.modelId, route.billing, route);
  return { name, model: route.model, provider: route.provider, billing: route.billing, ...(route.pool ? { poolKey: routePayerKey(route) } : {}), ...(route.account ? { account: route.account } : {}) };
}

export function liveBrainSupplyPort(payerCurve = livePayerCurve): BrainSupplyPort {
  const catalog = loadLlmCatalog();
  return { payerCurve, poolFactor: livePoolFactor, resolve: (name) => resolveBrain(name, catalog), seed: seedBrainEnv, ping: (brain, _env, timeoutMs) => pingBrainTool(brain, timeoutMs), now: () => Date.now() };
}
