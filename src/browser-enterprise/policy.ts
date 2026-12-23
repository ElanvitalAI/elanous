import { parse } from 'yaml';
import defaults from '../../graphs/policies/browser-enterprise.yaml';
import type {
  EnterpriseSettings,
  EvaluateAction,
  EvaluateExtension,
  EvaluateSite,
  PolicyDecision,
  SitePolicy,
} from './contract.js';

const EXTENSION_ID_RE = /^[a-p]{32}$/;

function originOf(address: string): string | null {
  try {
    const url = new URL(address);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url.origin : null;
  } catch {
    return null;
  }
}

function parseDecision(value: unknown, kind: 'site' | 'action'): PolicyDecision {
  if (value === 'allow' || value === 'ask' || value === 'deny') return value;
  throw new Error(`Invalid browser ${kind} policy decision.`);
}

export function parseSitePolicy(raw: unknown): SitePolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid browser site policy.');
  const {
    default_decision: fallback = defaults.default_decision,
    sites = {},
    default_action_decision: actionFallback = defaults.default_action_decision,
    actions = {},
  } = raw as Record<string, unknown>;
  if (!sites || typeof sites !== 'object' || Array.isArray(sites)) throw new Error('Invalid browser site rules.');
  if (!actions || typeof actions !== 'object' || Array.isArray(actions)) throw new Error('Invalid browser action rules.');
  const siteEntries = Object.entries(sites);
  const actionEntries = Object.entries(actions);
  if (siteEntries.length + actionEntries.length > defaults.max_rules) {
    throw new Error(`Browser policy exceeds ${defaults.max_rules} rules.`);
  }
  return {
    defaultDecision: parseDecision(fallback, 'site'),
    sites: Object.fromEntries(siteEntries.map(([origin, value]) => {
      if (originOf(origin) !== origin) throw new Error('Browser site rules require canonical HTTP(S) origins.');
      return [origin, parseDecision(value, 'site')];
    })),
    defaultActionDecision: parseDecision(actionFallback, 'action'),
    actions: Object.fromEntries(actionEntries.map(([name, value]) => {
      const normalized = name.trim().toLowerCase();
      if (!normalized) throw new Error('Browser action rules require non-empty action names.');
      return [normalized, parseDecision(value, 'action')];
    })),
  };
}

export function parseApprovedExtensions(extensions: unknown): readonly string[] {
  if (!Array.isArray(extensions) || extensions.some(id => typeof id !== 'string' || !EXTENSION_ID_RE.test(id))) {
    throw new Error('Use valid Chromium extension IDs.');
  }
  const unique = [...new Set(extensions)];
  if (unique.length > defaults.max_extensions) {
    throw new Error(`Browser policy exceeds ${defaults.max_extensions} approved extensions.`);
  }
  return unique;
}

export function parseEnterprisePolicyPack(input: string | unknown): EnterpriseSettings {
  const raw = typeof input === 'string' ? parse(input, { maxAliasCount: 0 }) : input;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid browser enterprise policy pack.');
  const record = raw as Record<string, unknown>;
  if (record.version !== defaults.version) throw new Error('Invalid browser enterprise policy pack version.');
  return {
    policy: parseSitePolicy(record),
    approvedExtensions: parseApprovedExtensions(record.extensions ?? []),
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

export const evaluateAction: EvaluateAction = (policy, action) => {
  const normalized = action.trim().toLowerCase();
  const actions = policy.actions ?? {};
  const fallback = policy.defaultActionDecision ?? (defaults.default_action_decision as PolicyDecision);
  const decision = normalized
    ? (Object.hasOwn(actions, normalized) ? actions[normalized]! : fallback)
    : 'deny';
  if (decision === 'allow' && normalized) return { status: 'allowed', action: normalized };
  const ask = decision === 'ask';
  return {
    status: ask ? 'approval-required' : 'refused',
    action: normalized || action,
    card: {
      kind: 'browser-action-policy',
      title: ask ? 'Approve browser action?' : 'Action blocked by your administrator',
      detail: normalized || 'This action is outside the browser action policy.',
    },
  };
};

export const evaluateExtension: EvaluateExtension = (approvedExtensions, extensionId) => {
  if (EXTENSION_ID_RE.test(extensionId) && approvedExtensions.includes(extensionId)) {
    return { status: 'allowed', extensionId };
  }
  return {
    status: 'refused',
    extensionId,
    card: {
      kind: 'browser-extension-policy',
      title: 'Extension blocked by your administrator',
      detail: EXTENSION_ID_RE.test(extensionId) ? extensionId : 'Invalid extension ID.',
    },
  };
};
