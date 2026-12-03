/**
 * Manifest `bus:` linter for `bus/v1` (BUS-PUBLIC-CONTRACT · 0.4.6 P1).
 *
 * Custom / 3rd-party agents declare `bus: { address: "loop:<role>", reads: [...], writes: [...] }`
 * in their agent manifest to participate in the context bus without core code edits.
 * This linter validates address format, vocabulary membership, profile write permissions,
 * and reserved namespace boundaries fail-closed.
 */
import {
  BUS_V1_PROFILES,
  isBusV1CoreKind,
  isValidBusV1Kind,
  isValidRoleAddress,
  parseExtensionKind,
  type BusV1PermissionsPolicy,
  type BusV1Profile,
} from './contract.js';

export interface AgentManifestBusDecl {
  readonly address: string;
  readonly profile?: BusV1Profile;
  readonly spaces?: readonly string[];
  readonly reads: readonly string[];
  readonly writes: readonly string[];
}

export interface AgentManifestLike {
  readonly name?: string;
  readonly bus?: unknown;
}

export interface BusManifestLintIssue {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly field: string;
  readonly message: string;
}

export interface BusManifestLintResult {
  readonly ok: boolean;
  readonly address?: string;
  readonly profile: BusV1Profile;
  readonly issues: readonly BusManifestLintIssue[];
}

export interface BusManifestLintOptions {
  /** Profile enforced by host policy (overrides manifest's self-declared profile when stricter). */
  readonly enforcedProfile?: BusV1Profile;
  /** Extension namespaces granted to this agent by the host. */
  readonly grantedNamespaces?: readonly string[];
}

const EXTENSION_WILDCARD_RE = /^x-([a-z0-9][a-z0-9-]*)\.\*$/u;
const SPACE_RE = /^[A-Z0-9][A-Z0-9_-]{0,63}$/u;

function parseKindOrWildcard(token: string): { kind: 'core' | 'ext' | 'ext-wildcard' | 'invalid'; namespace?: string } {
  if (isBusV1CoreKind(token)) return { kind: 'core' };
  const ext = parseExtensionKind(token);
  if (ext) return { kind: 'ext', namespace: ext.namespace };
  const wc = EXTENSION_WILDCARD_RE.exec(token);
  if (wc) return { kind: 'ext-wildcard', namespace: wc[1]! };
  return { kind: 'invalid' };
}

/** Lint a custom/3rd-party agent manifest's `bus:` declaration against `bus/v1` rules. */
export function lintAgentBusManifest(
  manifest: AgentManifestLike,
  policy: BusV1PermissionsPolicy,
  options: BusManifestLintOptions = {},
): BusManifestLintResult {
  const issues: BusManifestLintIssue[] = [];
  const rawBus = manifest.bus;
  const fallbackProfile: BusV1Profile = options.enforcedProfile ?? 'third-party';

  if (!rawBus || typeof rawBus !== 'object' || Array.isArray(rawBus)) {
    issues.push({ severity: 'error', code: 'missing-bus-section', field: 'bus', message: 'manifest must declare a bus object' });
    return { ok: false, profile: fallbackProfile, issues };
  }

  const bus = rawBus as Record<string, unknown>;
  const allowedKeys = new Set(['address', 'profile', 'spaces', 'reads', 'writes']);
  for (const key of Object.keys(bus)) {
    if (!allowedKeys.has(key)) {
      issues.push({ severity: 'error', code: 'unknown-bus-field', field: `bus.${key}`, message: `unexpected bus field "${key}"` });
    }
  }

  let profile: BusV1Profile = fallbackProfile;
  if (bus.profile !== undefined) {
    if (typeof bus.profile !== 'string' || !(BUS_V1_PROFILES as readonly string[]).includes(bus.profile)) {
      issues.push({ severity: 'error', code: 'invalid-profile', field: 'bus.profile', message: `unknown bus profile "${String(bus.profile)}"` });
    } else if (options.enforcedProfile && bus.profile !== options.enforcedProfile) {
      issues.push({
        severity: 'error',
        code: 'profile-escalation-forbidden',
        field: 'bus.profile',
        message: `manifest declares profile "${bus.profile}" but host enforces "${options.enforcedProfile}"`,
      });
    } else {
      profile = bus.profile as BusV1Profile;
    }
  }

  let address: string | undefined;
  if (typeof bus.address !== 'string' || !isValidRoleAddress(bus.address)) {
    issues.push({
      severity: 'error',
      code: 'invalid-address',
      field: 'bus.address',
      message: `bus.address must match loop:<role> (got "${String(bus.address)}")`,
    });
  } else {
    address = bus.address;
  }

  if (bus.spaces !== undefined) {
    if (!Array.isArray(bus.spaces) || !bus.spaces.every((s) => typeof s === 'string' && SPACE_RE.test(s))) {
      issues.push({ severity: 'error', code: 'invalid-spaces', field: 'bus.spaces', message: 'bus.spaces must be an array of valid space names' });
    }
  }

  const checkList = (field: 'reads' | 'writes', rawVal: unknown): string[] => {
    if (!Array.isArray(rawVal)) {
      issues.push({ severity: 'error', code: `invalid-${field}`, field: `bus.${field}`, message: `bus.${field} must be an array of bus/v1 kinds` });
      return [];
    }
    const seen = new Set<string>();
    const valid: string[] = [];
    for (let i = 0; i < rawVal.length; i++) {
      const item = rawVal[i];
      if (typeof item !== 'string' || item.trim().length === 0) {
        issues.push({ severity: 'error', code: 'invalid-kind-type', field: `bus.${field}[${i}]`, message: 'kind entry must be a non-empty string' });
        continue;
      }
      if (seen.has(item)) {
        issues.push({ severity: 'warning', code: 'duplicate-kind', field: `bus.${field}[${i}]`, message: `duplicate kind "${item}"` });
        continue;
      }
      seen.add(item);
      const parsed = parseKindOrWildcard(item);
      if (parsed.kind === 'invalid' && !isValidBusV1Kind(item)) {
        issues.push({ severity: 'error', code: 'unknown-kind', field: `bus.${field}[${i}]`, message: `invalid bus/v1 kind "${item}"` });
        continue;
      }
      valid.push(item);
    }
    return valid;
  };

  const reads = checkList('reads', bus.reads);
  const writes = checkList('writes', bus.writes);
  if (reads.length === 0 && writes.length === 0) {
    issues.push({ severity: 'warning', code: 'empty-participation', field: 'bus', message: 'bus declares neither reads nor writes' });
  }

  // Enforce permission profile write allowlist + namespace rules on every declared write.
  const rule = policy.profiles[profile];
  const grantedNs = options.grantedNamespaces;
  for (let i = 0; i < writes.length; i++) {
    const kind = writes[i]!;
    const parsed = parseKindOrWildcard(kind);
    if (parsed.kind === 'core') {
      if (!rule.writes.includes(kind as typeof rule.writes[number])) {
        issues.push({
          severity: 'error',
          code: 'profile-write-forbidden',
          field: `bus.writes[${i}]`,
          message: `profile "${profile}" is not allowed to write "${kind}"`,
        });
      }
    } else if (parsed.kind === 'ext' || parsed.kind === 'ext-wildcard') {
      const ns = parsed.namespace!;
      if (rule.allowExtensions === 'none') {
        issues.push({
          severity: 'error',
          code: 'extensions-forbidden',
          field: `bus.writes[${i}]`,
          message: `profile "${profile}" cannot write extension kind "${kind}"`,
        });
      } else if (rule.allowExtensions === 'granted') {
        if (policy.reservedNamespaces.includes(ns)) {
          issues.push({
            severity: 'error',
            code: 'reserved-namespace',
            field: `bus.writes[${i}]`,
            message: `extension namespace "${ns}" is reserved by host`,
          });
        } else if (grantedNs && !grantedNs.includes(ns)) {
          issues.push({
            severity: 'error',
            code: 'namespace-not-granted',
            field: `bus.writes[${i}]`,
            message: `extension namespace "${ns}" is not in host grantedNamespaces`,
          });
        }
      }
    }
  }

  const ok = issues.every((i) => i.severity !== 'error');
  return { ok, ...(address ? { address } : {}), profile, issues };
}
