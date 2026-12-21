// HOST-CLASS-FROM-LEDGER (대표 12-21 07:3x «리터럴 박혀 있거나 그런 내용 모두 제거» · 12-09 «선택·제외는 세계 원장»).
// A spot host is what the world ledger says it is — the row's `preemptible` flag or its `billing:spot` tag (guardian-spot-workers
// writes both when it registers a spot) — never the shape of its name. One pure predicate every classifier calls.
import type { HostFact } from './types.js';

// Explicit non-spot billing wins over a stale preemptible flag from older fallback launches.
export function billingTier(tags?: readonly string[]): 'local' | 'fixed' | 'spot' | undefined {
  if (tags?.includes('billing:owned')) return 'local';
  if (tags?.includes('billing:on-demand') || tags?.includes('billing:fixed') || tags?.includes('billing:ondemand')) return 'fixed';
  if (tags?.includes('billing:spot')) return 'spot';
  return undefined;
}

/** Pure: is this host row a spot (ledger fields only · no name rule). */
export const isSpotFact = (f: Pick<HostFact, 'preemptible'> & { readonly tags?: readonly string[] }): boolean =>
  (billingTier(f.tags) ?? (f.preemptible ? 'spot' : undefined)) === 'spot';

// Preemptible describes recovery and HQ shipping. A disposable on-demand fallback still bills as fixed (billing tags win).
export function workerMarket(f: Partial<Pick<HostFact, 'paid' | 'tags' | 'preemptible'>>): 'local' | 'spot' | 'fixed' {
  return billingTier(f.tags) ?? (f.preemptible ? 'spot' : f.paid ? 'fixed' : 'local');
}
