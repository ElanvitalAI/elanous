// kit/guard host-lease-policy — protected-host lease rules backed by `kit/resource-facts/defaults.ts` (zero host literals here).
import { defaultHostLeaseFallback } from '../resource-facts/defaults.js';

export type HostLeasePolicyReason = 'exclusive-lease-conflict' | 'host-purpose-restricted';
export interface HostLeasePolicyInput { host: string; consumer: string; purpose: string }
export interface HostLeasePolicy {
  allowed: boolean;
  reason?: HostLeasePolicyReason;
  alternatives: string[];
  exclusive: boolean;
}

const leaseFallback = defaultHostLeaseFallback();
export const HOST_LEASE_ALTERNATIVE_HOSTS = leaseFallback.alternatives;

/** Shared protected-host policy for both the simulator and Nexus-backed admission. */
export function evaluateHostLeasePolicy(request: HostLeasePolicyInput): HostLeasePolicy {
  for (const rule of leaseFallback.rules) {
    if (request.host !== rule.host) continue;
    const matched = rule.matchKey === 'consumer'
      ? request.consumer === rule.matchValue
      : request.purpose === rule.matchValue;
    return matched
      ? { allowed: true, alternatives: [], exclusive: true }
      : { allowed: false, reason: rule.denyReason, alternatives: [...HOST_LEASE_ALTERNATIVE_HOSTS], exclusive: true };
  }
  return { allowed: true, alternatives: [], exclusive: false };
}
