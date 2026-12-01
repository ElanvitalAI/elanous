// GRAPH-PACK-VERSION-PIN (0.4.12 P1):
// Enforces exact knowhow pack version (and optional SHA-256 content digest) pinning
// for graph nodes so runs never silently float on bare pack names or "latest" aliases.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface PackVersionPinPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly requireVersionPin: boolean;
  readonly allowSemverRange: boolean;
  readonly verifyContentDigestWhenPinned: boolean;
  readonly recordPinProvenanceReceipt: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-pack-version-pin.yaml',
);

export function loadPackVersionPinPolicy(
  policyPath = DEFAULT_POLICY_PATH,
): PackVersionPinPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<PackVersionPinPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`graph-pack-version-pin policy invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'graph-pack-version-pin',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'GRAPH-PACK-VERSION-PIN',
    requireVersionPin: raw.requireVersionPin !== false,
    allowSemverRange: raw.allowSemverRange === true,
    verifyContentDigestWhenPinned: raw.verifyContentDigestWhenPinned !== false,
    recordPinProvenanceReceipt: raw.recordPinProvenanceReceipt !== false,
  };
}

export type PackPinErrorCode =
  | 'empty_pack_ref'
  | 'unpinned_pack_ref'
  | 'invalid_pack_slug'
  | 'floating_version_forbidden'
  | 'invalid_version_format'
  | 'invalid_digest_format'
  | 'pinned_version_not_found'
  | 'digest_mismatch';

export interface PackPinError {
  readonly ref: string;
  readonly code: PackPinErrorCode;
  readonly message: string;
}

export interface ParsedPackPin {
  readonly rawRef: string;
  readonly slug: string;
  readonly version: string;
  readonly expectedSha256?: string;
}

export interface KnowhowPackCatalogEntry {
  readonly slug: string;
  readonly version: string;
  readonly content: string;
  readonly contentSha256?: string;
}

export interface ResolvedPinnedPack {
  readonly ref: string;
  readonly slug: string;
  readonly version: string;
  readonly contentSha256: string;
  readonly content: string;
  readonly digestVerified: boolean;
}

export interface PackPinResolutionReceipt {
  readonly ok: boolean;
  readonly cellId: string;
  readonly policyId: string;
  readonly pinned: readonly ResolvedPinnedPack[];
  readonly errors: readonly PackPinError[];
  readonly canonicalDigest: string;
}

const VALID_SLUG = /^[a-z0-9][a-z0-9._-]*$/i;
const EXACT_VERSION = /^v?\d+(?:\.\d+){0,2}(?:-[a-z0-9.-]+)?$/i;
const FLOATING_VERSION = /^(?:latest|next|canary|\*|[~^><=].*)$/i;
const HEX64 = /^[0-9a-f]{64}$/i;

export function computePackContentSha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Parse a graph node's declared knowhow pack reference (`[pack:]<slug>@<version>[#sha256:<64hex>]`).
 * Refuses bare pack names (unpinned) and floating version ranges fail-closed.
 */
export function parsePackVersionPin(
  rawRef: string,
  policy: PackVersionPinPolicy = loadPackVersionPinPolicy(),
): { readonly ok: true; readonly pin: ParsedPackPin } | { readonly ok: false; readonly error: PackPinError } {
  const trimmed = rawRef.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: { ref: rawRef, code: 'empty_pack_ref', message: 'pack reference must be non-empty' },
    };
  }

  const withoutPrefix = trimmed.startsWith('pack:') ? trimmed.slice('pack:'.length) : trimmed;
  let mainPart = withoutPrefix;
  let expectedSha256: string | undefined;

  const hashIdx = withoutPrefix.indexOf('#');
  if (hashIdx !== -1) {
    mainPart = withoutPrefix.slice(0, hashIdx);
    const frag = withoutPrefix.slice(hashIdx + 1);
    if (!frag.startsWith('sha256:')) {
      return {
        ok: false,
        error: {
          ref: rawRef,
          code: 'invalid_digest_format',
          message: `digest pin in '${rawRef}' must use '#sha256:<64hex>'`,
        },
      };
    }
    const hex = frag.slice('sha256:'.length).toLowerCase();
    if (!HEX64.test(hex)) {
      return {
        ok: false,
        error: {
          ref: rawRef,
          code: 'invalid_digest_format',
          message: `digest pin in '${rawRef}' is not 64 hex chars`,
        },
      };
    }
    expectedSha256 = hex;
  }

  const atIdx = mainPart.lastIndexOf('@');
  if (atIdx === -1) {
    if (policy.requireVersionPin) {
      return {
        ok: false,
        error: {
          ref: rawRef,
          code: 'unpinned_pack_ref',
          message: `bare pack name '${rawRef}' is unpinned; declare explicit '<slug>@<version>'`,
        },
      };
    }
    return {
      ok: false,
      error: {
        ref: rawRef,
        code: 'unpinned_pack_ref',
        message: `pack '${rawRef}' lacks '@<version>'`,
      },
    };
  }

  const slug = mainPart.slice(0, atIdx).trim();
  const version = mainPart.slice(atIdx + 1).trim();

  if (!VALID_SLUG.test(slug)) {
    return {
      ok: false,
      error: {
        ref: rawRef,
        code: 'invalid_pack_slug',
        message: `invalid pack slug '${slug}' in '${rawRef}'`,
      },
    };
  }

  if (!version || FLOATING_VERSION.test(version)) {
    return {
      ok: false,
      error: {
        ref: rawRef,
        code: 'floating_version_forbidden',
        message: `floating or empty pack version '${version}' is forbidden in '${rawRef}'`,
      },
    };
  }

  if (!policy.allowSemverRange && !EXACT_VERSION.test(version)) {
    return {
      ok: false,
      error: {
        ref: rawRef,
        code: 'invalid_version_format',
        message: `pack version '${version}' in '${rawRef}' must be an exact pinned version`,
      },
    };
  }

  return {
    ok: true,
    pin: {
      rawRef: trimmed,
      slug,
      version,
      ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
    },
  };
}

/**
 * Resolve a list of pinned knowhow pack references against a versioned catalog fail-closed.
 * Never silently substitutes another version when the pinned version is absent.
 */
export function resolvePinnedKnowhowPacks(
  declaredRefs: readonly string[],
  catalog: readonly KnowhowPackCatalogEntry[],
  policy: PackVersionPinPolicy = loadPackVersionPinPolicy(),
): PackPinResolutionReceipt {
  const bySlugAndVersion = new Map<string, KnowhowPackCatalogEntry>();
  for (const entry of catalog) {
    bySlugAndVersion.set(`${entry.slug}@${entry.version}`, entry);
  }

  const pinned: ResolvedPinnedPack[] = [];
  const errors: PackPinError[] = [];

  for (const rawRef of declaredRefs) {
    const parsed = parsePackVersionPin(rawRef, policy);
    if (!parsed.ok) {
      errors.push(parsed.error);
      continue;
    }

    const { pin } = parsed;
    const match = bySlugAndVersion.get(`${pin.slug}@${pin.version}`);
    if (!match) {
      errors.push({
        ref: rawRef,
        code: 'pinned_version_not_found',
        message: `pinned knowhow pack '${pin.slug}@${pin.version}' not found in catalog (no silent version fallback)`,
      });
      continue;
    }

    const actualSha = (match.contentSha256 ?? computePackContentSha256(match.content)).toLowerCase();
    if (policy.verifyContentDigestWhenPinned && pin.expectedSha256 !== undefined) {
      if (actualSha !== pin.expectedSha256) {
        errors.push({
          ref: rawRef,
          code: 'digest_mismatch',
          message: `digest mismatch for '${pin.slug}@${pin.version}': expected ${pin.expectedSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}`,
        });
        continue;
      }
    }

    pinned.push({
      ref: pin.rawRef,
      slug: pin.slug,
      version: pin.version,
      contentSha256: actualSha,
      content: match.content,
      digestVerified: pin.expectedSha256 !== undefined,
    });
  }

  const canonicalPayload = {
    ok: errors.length === 0,
    pinned: pinned.map((p) => ({
      slug: p.slug,
      version: p.version,
      contentSha256: p.contentSha256,
    })),
    errors: errors.map((e) => ({ ref: e.ref, code: e.code })),
  };
  const canonicalDigest = createHash('sha256')
    .update(JSON.stringify(canonicalPayload))
    .digest('hex');

  return {
    ok: errors.length === 0,
    cellId: policy.cellId,
    policyId: policy.policyId,
    pinned,
    errors,
    canonicalDigest,
  };
}
