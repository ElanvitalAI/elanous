import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { QueueReason } from './index.js';

export type ValueTier = 'signature-only' | 'evidence-needed' | 'others';
const tiers: readonly ValueTier[] = ['signature-only', 'evidence-needed', 'others'];
/** Ordering is policy, not signing authority. Invalid policy fails visibly before work starts. */
export function valueOrder(raw: unknown = parse(readFileSync(new URL('../../../graphs/policies/judge-queue.yaml', import.meta.url), 'utf8')).value_order): readonly ValueTier[] {
  if (!Array.isArray(raw) || raw.length !== tiers.length || new Set(raw).size !== tiers.length || raw.some(t => !tiers.includes(t)))
    throw new Error('judge-queue.value_order must contain each value tier exactly once');
  return raw;
}
export function valueTier(reason: QueueReason, needsEvidence = false): ValueTier {
  if (reason === 'signable') return needsEvidence ? 'evidence-needed' : 'signature-only';
  return reason === 'missing' || reason === 'sign-refused' ? 'evidence-needed' : 'others';
}
export interface ValueRow { readonly tier: ValueTier; readonly since?: string }
/** Oldest first within a tier; unknown age goes last, ties preserve input order. */
export function compareValue(a: ValueRow, b: ValueRow, order: readonly ValueTier[]): number {
  const age = (s?: string) => s && Number.isFinite(Date.parse(s)) ? Date.parse(s) : Number.MAX_SAFE_INTEGER;
  return order.indexOf(a.tier) - order.indexOf(b.tier) || age(a.since) - age(b.since);
}
