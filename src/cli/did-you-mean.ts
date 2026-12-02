// ENTITY-NAME-DID-YOU-MEAN (0.4.12 P1):
// Fail-closed "Did you mean?" suggestion engine for CLI entity identifiers
// (seat names, cell IDs, model names, plugin names, PR numbers).
// Never auto-executes on a typo: refuses unknown names and surfaces ranked close matches.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { editDistance } from '../tool-name-suggest.js';

export type EntityKind = 'seat' | 'cell' | 'model' | 'plugin' | 'pr';

export interface DidYouMeanPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly maxSuggestions: number;
  readonly maxEditDistance: number;
  readonly maxDistanceRatio: number;
  readonly minPrefixMatchLength: number;
  readonly autoExecuteOnTypo: boolean;
  readonly supportedEntityKinds: readonly EntityKind[];
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/entity-name-did-you-mean.yaml',
);

export function loadDidYouMeanPolicy(policyPath = DEFAULT_POLICY_PATH): DidYouMeanPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<DidYouMeanPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`entity-name-did-you-mean policy invalid at ${policyPath}`);
  }
  if (
    typeof raw.maxSuggestions !== 'number' ||
    !Number.isFinite(raw.maxSuggestions) ||
    raw.maxSuggestions < 1 ||
    typeof raw.maxEditDistance !== 'number' ||
    !Number.isFinite(raw.maxEditDistance) ||
    raw.maxEditDistance < 1 ||
    typeof raw.maxDistanceRatio !== 'number' ||
    !Number.isFinite(raw.maxDistanceRatio) ||
    raw.maxDistanceRatio <= 0
  ) {
    throw new Error(`entity-name-did-you-mean numeric policy fields invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'entity-name-did-you-mean',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'ENTITY-NAME-DID-YOU-MEAN',
    maxSuggestions: Math.floor(raw.maxSuggestions),
    maxEditDistance: Math.floor(raw.maxEditDistance),
    maxDistanceRatio: raw.maxDistanceRatio,
    minPrefixMatchLength:
      typeof raw.minPrefixMatchLength === 'number' && raw.minPrefixMatchLength >= 1
        ? Math.floor(raw.minPrefixMatchLength)
        : 1,
    autoExecuteOnTypo: raw.autoExecuteOnTypo === true,
    supportedEntityKinds: Array.isArray(raw.supportedEntityKinds)
      ? (raw.supportedEntityKinds as EntityKind[])
      : ['seat', 'cell', 'model', 'plugin', 'pr'],
  };
}

export interface EntityLookupResult {
  readonly entityKind: EntityKind;
  readonly attempted: string;
  readonly found: boolean;
  readonly matched?: string;
  readonly exactCase: boolean;
  readonly autoExecuted: false;
  readonly suggestions: readonly string[];
  readonly message?: string;
}

export class UnknownEntityError extends Error {
  readonly code = 'unknown_entity';
  readonly entityKind: EntityKind;
  readonly attempted: string;
  readonly suggestions: readonly string[];
  readonly autoExecuted = false as const;

  constructor(entityKind: EntityKind, attempted: string, suggestions: readonly string[]) {
    super(formatDidYouMeanMessage(entityKind, attempted, suggestions));
    this.name = 'UnknownEntityError';
    this.entityKind = entityKind;
    this.attempted = attempted;
    this.suggestions = suggestions;
  }
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

export function formatDidYouMeanMessage(
  entityKind: EntityKind,
  attempted: string,
  suggestions: readonly string[],
): string {
  if (suggestions.length > 0) {
    return `unknown ${entityKind} '${attempted}' — 혹시 이것? (did you mean): ${suggestions.join(', ')}`;
  }
  return `unknown ${entityKind} '${attempted}' (not found in ${entityKind} registry)`;
}

/**
 * Look up `attempted` in `registered` without auto-executing on typos.
 * Returns exact match when present; otherwise returns up to `policy.maxSuggestions`
 * ranked close candidates plus a formatted CLI refusal message.
 */
export function lookupEntityWithSuggestions(
  entityKind: EntityKind,
  attempted: string,
  registered: readonly string[],
  opts?: { readonly policy?: DidYouMeanPolicy; readonly caseInsensitiveExact?: boolean },
): EntityLookupResult {
  const policy = opts?.policy ?? loadDidYouMeanPolicy();
  const trimmed = attempted.trim();
  const uniqueCandidates = [...new Set(registered.map((x) => x.trim()).filter(Boolean))];

  if (!trimmed) {
    return {
      entityKind,
      attempted,
      found: false,
      exactCase: false,
      autoExecuted: false,
      suggestions: [],
      message: formatDidYouMeanMessage(entityKind, attempted, []),
    };
  }

  // 1. Exact string match.
  if (uniqueCandidates.includes(trimmed)) {
    return {
      entityKind,
      attempted: trimmed,
      found: true,
      matched: trimmed,
      exactCase: true,
      autoExecuted: false,
      suggestions: [],
    };
  }

  // 2. Optional case-insensitive exact match (still surfaced as matched if enabled).
  const lower = trimmed.toLowerCase();
  if (opts?.caseInsensitiveExact) {
    const ci = uniqueCandidates.find((c) => c.toLowerCase() === lower);
    if (ci) {
      return {
        entityKind,
        attempted: trimmed,
        found: true,
        matched: ci,
        exactCase: false,
        autoExecuted: false,
        suggestions: [],
      };
    }
  }

  // 3. Typo scoring (never auto-executes).
  const normAttempt = normalizeToken(trimmed);
  const ratioCap = Math.max(1, Math.ceil(normAttempt.length * policy.maxDistanceRatio));
  const threshold = Math.min(policy.maxEditDistance, ratioCap);

  const scored: Array<{
    readonly name: string;
    readonly dist: number;
    readonly normDist: number;
    readonly prefixHit: number;
  }> = [];

  for (const candidate of uniqueCandidates) {
    const rawDist = editDistance(trimmed, candidate);
    const normCand = normalizeToken(candidate);
    const normDist = editDistance(normAttempt, normCand);
    const bestDist = Math.min(rawDist, normDist);
    const prefixHit =
      normCand.startsWith(normAttempt) || normAttempt.startsWith(normCand) ? 0 : 1;

    if (bestDist <= threshold || (prefixHit === 0 && normAttempt.length >= policy.minPrefixMatchLength)) {
      scored.push({ name: candidate, dist: bestDist, normDist, prefixHit });
    }
  }

  scored.sort(
    (a, b) =>
      a.dist - b.dist ||
      a.prefixHit - b.prefixHit ||
      a.normDist - b.normDist ||
      a.name.localeCompare(b.name),
  );

  const suggestions = scored.slice(0, policy.maxSuggestions).map((s) => s.name);

  return {
    entityKind,
    attempted: trimmed,
    found: false,
    exactCase: false,
    autoExecuted: false,
    suggestions,
    message: formatDidYouMeanMessage(entityKind, trimmed, suggestions),
  };
}

/**
 * Resolve a registered entity identifier or throw `UnknownEntityError` with ranked suggestions.
 * Guarantees typos are refused rather than silently auto-executed.
 */
export function resolveRegisteredEntityOrThrow(
  entityKind: EntityKind,
  attempted: string,
  registered: readonly string[],
  opts?: { readonly policy?: DidYouMeanPolicy; readonly caseInsensitiveExact?: boolean },
): string {
  const result = lookupEntityWithSuggestions(entityKind, attempted, registered, opts);
  if (result.found && result.matched !== undefined) {
    return result.matched;
  }
  throw new UnknownEntityError(entityKind, attempted.trim(), result.suggestions);
}
