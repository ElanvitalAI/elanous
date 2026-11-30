// JUD-RESTRICTION-AS-POLICY: restriction validation, matching and command-conflict lint.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { lintRestrictions, isRestrictionActive } from './restriction-policy.js';

export interface RestrictionSubject { readonly cell?: string; readonly hand?: string }

export interface Restriction {
  id: string;
  issuer: string;
  reason: string;
  /** Exact cell or hand ID prefixed by cell: or hand:; * matches all of that kind. */
  scope: string;
  /** ISO timestamp with explicit UTC offset. */
  expires: string;
}

export function parseRestrictions(yaml: string): Restriction[] {
  const doc: unknown = Bun.YAML.parse(yaml);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('policy must be a mapping');
  const entries = (doc as Record<string, unknown>).restrictions;
  if (!Array.isArray(entries)) throw new Error('restrictions must be an array');
  const ids = new Set<string>();
  const parsed = entries.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`restriction ${index}: expected mapping`);
    const row = raw as Record<string, unknown>;
    for (const field of ['id', 'issuer', 'reason', 'scope', 'expires'] as const) {
      if (typeof row[field] !== 'string' || !row[field].trim()) throw new Error(`restriction ${index}: missing ${field}`);
    }
    const { id, issuer, reason, scope, expires } = row as unknown as Restriction;
    // Scope identifiers are case-insensitive; policy IDs must not alias either.
    const idKey = id.trim().toUpperCase();
    if (ids.has(idKey)) throw new Error(`duplicate restriction id: ${id}`);
    ids.add(idKey);
    if (!/^(?![aA][lL][lL]$)(?:(?:cell|hand):(?:\*|[A-Za-z0-9][A-Za-z0-9._-]*)|[A-Za-z0-9][A-Za-z0-9._-]*)$/.test(scope)) throw new Error(`restriction ${id}: invalid scope`);
    const date = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(expires);
    if (!date || !Number.isFinite(Date.parse(expires))) throw new Error(`restriction ${id}: invalid expires`);
    const day = new Date(`${date[1]}-${date[2]}-${date[3]}T00:00:00Z`);
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== `${date[1]}-${date[2]}-${date[3]}`) throw new Error(`restriction ${id}: invalid expires`);
    return { id, issuer, reason, scope, expires };
  });
  const issues = lintRestrictions(parsed);
  if (issues.length) throw new Error(`invalid judging policy: ${issues.map(i => `${i.index}.${i.field}: ${i.message}`).join('; ')}`);
  return parsed;
}

/** Immutable exact-byte policy version for binding one request to one snapshot. */
export interface RestrictionSnapshot {
  readonly version: string;
  readonly restrictions: readonly Readonly<Restriction>[];
}

export function restrictionSnapshot(raw: string): RestrictionSnapshot {
  const restrictions = parseRestrictions(raw).map((entry) => Object.freeze(entry));
  return Object.freeze({
    version: createHash('sha256').update(raw, 'utf8').digest('hex'),
    restrictions: Object.freeze(restrictions),
  });
}

export function loadRestrictionSnapshot(path: string): RestrictionSnapshot {
  return restrictionSnapshot(readFileSync(path, 'utf8'));
}

/** Bind both policy bytes and expiry evaluation time once per request. */
export function bindRestrictionRequest(path: string, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid restriction evaluation time');
  const snapshot = loadRestrictionSnapshot(path);
  const evaluatedAt = now.getTime();
  return Object.freeze({
    version: snapshot.version,
    evaluatedAt,
    matching(subject: RestrictionSubject): readonly Readonly<Restriction>[] {
      return restrictionsFor(snapshot.restrictions, subject, new Date(evaluatedAt));
    },
  });
}

export function loadRestrictions(path: string): Restriction[] {
  return parseRestrictions(readFileSync(path, 'utf8'));
}

/** A sourced, actual required execution; a directive's `only` allow-list is not such a command. */
export interface CrownExecutionCommand {
  readonly source: string;
  readonly action: string;
  readonly cell?: string;
  readonly hand?: string;
}

/** Match only explicit execution targets. Incomplete evidence must never become a no-conflict verdict. */
export function lintCrownExecutionConflict(
  restrictions: readonly Restriction[], command: CrownExecutionCommand, now: Date,
): { verdict: 'conflict' | 'clear' | 'unknown'; evidence: string[] } {
  const evidence = [`directive:${command.source || 'unknown'}`, `action:${command.action || 'unknown'}`];
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return { verdict: 'unknown', evidence: [...evidence, 'invalid-evaluation-time'] };
  }
  if (!command.source.trim() || !command.action.trim() || (!command.cell?.trim() && !command.hand?.trim())) {
    return { verdict: 'unknown', evidence: [...evidence, 'missing explicit execution target or source'] };
  }
  const active = restrictions.filter(r => isRestrictionActive(r, now.getTime()));
  const matches = restrictionsFor(active, command, now);
  if (matches.length) return { verdict: 'conflict', evidence: [...evidence, ...matches.map(r => `restriction:${r.id} scope:${r.scope} expires:${r.expires}`)] };
  const missingKind = active.filter(r => r.scope.toLowerCase().startsWith('hand:') ? !command.hand?.trim() : !command.cell?.trim());
  if (missingKind.length) return { verdict: 'unknown', evidence: [...evidence, ...missingKind.map(r => `restriction:${r.id} scope:${r.scope} target missing`)] };
  return { verdict: 'clear', evidence: [...evidence, 'no active matching restrictions'] };
}

export function restrictionsFor(restrictions: readonly Restriction[], target: { cell?: string; hand?: string }, now: Date): Restriction[] {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid current time');
  return restrictions.filter(r => {
    if (!isRestrictionActive(r, now.getTime())) return false;
    const [kind, id] = (r.scope.includes(':') ? r.scope.split(':') : ['cell', r.scope]) as ['cell' | 'hand', string];
    const actual = target[kind];
    return !!actual && (id === '*' || actual.toUpperCase() === id.toUpperCase());
  });
}
