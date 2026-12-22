// NO-SILENT-PAID-FALLBACK — is this brain paid for per use, and may a turn move to one on its own?
// S: 12-22 hand tabs opened on a subscription moved to OpenRouter credits when it failed (290 calls), with one passing status line.
// Q: where is «this one costs money» decided, for a tab, a subagent and a child harness alike?
// A: here. The catalog says how a provider is billed; `fallback_credits` (llm/accounts.yaml) is the one switch: false = a run that began
//    on a subscription stops instead of spending. A paid model somebody picked is not a fallback and never asks.
import { loadLlmAccountPack, podChild } from './llm-accounts.js';
import { loadLlmCatalog } from './llm-catalog.js';

/** No subscription route in the catalog = each use costs credits. A provider the catalog does not know counts as paid; `local` runs here. */
export function paysCredits(provider: string): boolean {
  if (provider === 'local') return false;
  return !loadLlmCatalog().models.some(m => m.routes.some(r => r.provider === provider && r.billing === 'subscription'));
}

/** May a run move to a paid brain by itself? On a host only an explicit `fallback_credits: false` says no. A Pod child
 *  follows its host's answer in the Job's environment (podJobManifest), whatever config or pack the image has. No answer there is a
 *  no: money is not spent on a guess. */
export function paidFallbackAllowed(): boolean {
  if (podChild()) return process.env.ELANOUS_PAID_FALLBACK === '1';
  try { return loadLlmAccountPack().pack?.fallbackCredits !== false; } catch { return true; }
}
