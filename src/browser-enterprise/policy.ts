import defaults from '../../graphs/policies/browser-enterprise.yaml';
import type { EvaluateSite, SiteDecision, SitePolicy } from './contract.js';

function originOf(address: string): string | null {
  try {
    const url = new URL(address);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.origin : null;
  } catch {
    return null;
  }
}

export function parseSitePolicy(raw: unknown): SitePolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid browser site policy.');
  const { default_decision: fallback = defaults.default_decision, sites = {} } = raw as Record<string, unknown>;
  function decision(value: unknown): SiteDecision {
    if (value === 'allow' || value === 'ask' || value === 'deny') return value;
    throw new Error('Invalid browser site policy decision.');
  }
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) throw new Error('Invalid browser site rules.');
  return {
    defaultDecision: decision(fallback),
    sites: Object.fromEntries(Object.entries(sites).map(([origin, value]) => {
      if (originOf(origin) !== origin) throw new Error('Browser site rules require canonical HTTP(S) origins.');
      return [origin, decision(value)];
    })),
  };
}

export const evaluateSite: EvaluateSite = (policy, address) => {
  const origin = originOf(address);
  const decision = origin ? (Object.hasOwn(policy.sites, origin) ? policy.sites[origin] : policy.defaultDecision) : 'deny';
  if (decision === 'allow' && origin) return { status: 'allowed', origin };
  const ask = decision === 'ask';
  return {
    status: ask ? 'approval-required' : 'refused',
    origin,
    card: {
      kind: 'browser-site-policy',
      title: ask ? 'Approve browser access to this site?' : 'Site blocked by your administrator',
      detail: origin ?? 'This address is outside the browser site policy.',
    },
  };
};
