/** Validation and expiry primitives for judging policy restrictions.
 * This module deliberately does not interpret scope or enforce restrictions.
 */
export interface PolicyRestriction {
  id: string;
  issuer: string;
  reason: string;
  scope: string;
  expires: string;
}

export interface RestrictionLintIssue {
  index: number;
  field: string;
  message: string;
}

/** Validate an untrusted restrictions value without silently discarding malformed entries. */
export function lintRestrictions(value: unknown): RestrictionLintIssue[] {
  if (!Array.isArray(value)) return [{ index: -1, field: 'restrictions', message: 'must be an array' }];
  const issues: RestrictionLintIssue[] = [];
  const ids = new Set<string>();
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push({ index, field: 'restriction', message: 'must be an object' });
      continue;
    }
    const entry = item as Record<string, unknown>;
    for (const field of ['id', 'issuer', 'reason', 'scope', 'expires'] as const) {
      if (typeof entry[field] !== 'string' || !entry[field].trim()) {
        issues.push({ index, field, message: 'must be a non-empty string' });
      }
    }
    if (typeof entry.scope === 'string' && entry.scope.trim() && !/^(?![aA][lL][lL]$)(?:(?:cell|hand):(?:\*|[A-Za-z0-9][A-Za-z0-9._-]*)|[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(entry.scope)) {
      issues.push({ index, field: 'scope', message: 'must be a cell: or hand: scope' });
    }
    if (typeof entry.id === 'string' && entry.id.trim()) {
      const id = entry.id.trim().toUpperCase();
      if (ids.has(id)) issues.push({ index, field: 'id', message: 'must be unique' });
      ids.add(id);
    }
    if (typeof entry.expires === 'string' && entry.expires.trim()) {
      const date = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(entry.expires);
      const calendar = date && new Date(`${date[1]}-${date[2]}-${date[3]}T00:00:00Z`);
      if (!date || !Number.isFinite(Date.parse(entry.expires)) || !calendar ||
          !Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== `${date[1]}-${date[2]}-${date[3]}`) {
        issues.push({ index, field: 'expires', message: 'must be a valid ISO timestamp with timezone' });
      }
    }
  }
  return issues;
}

/** A restriction expires at its expiry instant; callers must lint before use. */
export function isRestrictionActive(restriction: PolicyRestriction, now: number): boolean {
  const expires = Date.parse(restriction.expires);
  if (!Number.isFinite(expires) || !Number.isFinite(now)) throw new Error('invalid restriction expiry or clock');
  return now < expires;
}
