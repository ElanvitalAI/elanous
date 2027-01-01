// JUD-RESTRICTION-AS-POLICY: restriction validation, matching and command-conflict lint.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { parseUntil } from '../op-phase/index.js';
import { isOpFaceSeat } from '../../seat/director-seat.js';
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

const validateEntries = (entries: unknown[]): Restriction[] => {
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
};

export function parseRestrictions(yaml: string): Restriction[] {
  const doc: unknown = Bun.YAML.parse(yaml);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('policy must be a mapping');
  const entries = (doc as Record<string, unknown>).restrictions;
  if (!Array.isArray(entries)) throw new Error('restrictions must be an array');
  return validateEntries(entries);
}

export const runtimeRestrictionsPath = (stateRoot: string): string => join(stateRoot, 'judging-restrictions.json');

function readRuntimeRestrictions(stateRoot: string): { raw: string; entries: Restriction[] } {
  const file = runtimeRestrictionsPath(stateRoot);
  if (!existsSync(file)) return { raw: '', entries: [] };
  const raw = readFileSync(file, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('runtime restrictions must be an object');
  const entries = (parsed as Record<string, unknown>).restrictions;
  if (!Array.isArray(entries)) throw new Error('runtime restrictions must be an array');
  return { raw, entries: validateEntries(entries) };
}

/** Immutable exact-byte policy version for binding one request to one snapshot. */
export interface RestrictionSnapshot {
  readonly version: string;
  readonly restrictions: readonly Readonly<Restriction>[];
}

export function restrictionSnapshot(raw: string, runtimeRaw = ''): RestrictionSnapshot {
  const baseEntries = parseRestrictions(raw);
  let merged = baseEntries;
  if (runtimeRaw) {
    const parsed: unknown = JSON.parse(runtimeRaw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('runtime restrictions must be an object');
    const rt = (parsed as Record<string, unknown>).restrictions;
    if (!Array.isArray(rt)) throw new Error('runtime restrictions must be an array');
    merged = validateEntries([...baseEntries, ...rt]);
  }
  const restrictions = merged.map((entry) => Object.freeze(entry));
  return Object.freeze({
    version: createHash('sha256').update(runtimeRaw ? `${raw}\n${runtimeRaw}` : raw, 'utf8').digest('hex'),
    restrictions: Object.freeze(restrictions),
  });
}

export function loadRestrictionSnapshot(path: string, opts?: { readonly stateRoot?: string }): RestrictionSnapshot {
  const raw = readFileSync(path, 'utf8');
  const runtime = opts?.stateRoot ? readRuntimeRestrictions(opts.stateRoot) : { raw: '', entries: [] };
  return restrictionSnapshot(raw, runtime.raw);
}

/** Bind both policy bytes and expiry evaluation time once per request. */
export function bindRestrictionRequest(path: string, now = new Date(), opts?: { readonly stateRoot?: string }) {
  if (!Number.isFinite(now.getTime())) throw new Error('invalid restriction evaluation time');
  const snapshot = loadRestrictionSnapshot(path, opts);
  const evaluatedAt = now.getTime();
  return Object.freeze({
    version: snapshot.version,
    evaluatedAt,
    matching(subject: RestrictionSubject): readonly Readonly<Restriction>[] {
      return restrictionsFor(snapshot.restrictions, subject, new Date(evaluatedAt));
    },
  });
}

export function loadRestrictions(path: string, opts?: { readonly stateRoot?: string }): Restriction[] {
  return [...loadRestrictionSnapshot(path, opts).restrictions];
}

function writeRuntimeRestrictions(stateRoot: string, entries: readonly Restriction[]): void {
  const validated = validateEntries([...entries]);
  const file = runtimeRestrictionsPath(stateRoot);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ restrictions: validated }, null, 2)}\n`, 'utf8');
  renameSync(tmp, file);
}

/** Two seats that write at once must not lose one of the two entries. */
const locked = <T>(stateRoot: string, fn: () => T): T =>
  (require('../../context-bus/stream.js') as typeof import('../../context-bus/stream.js')).withBusLock(runtimeRestrictionsPath(stateRoot), fn);

const normalizeScope = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('name is required');
  return /^(?:cell|hand):/iu.test(trimmed) ? trimmed : `cell:${trimmed}`;
};

/** Reserve a cell or hand on the `restrictions` list without a PR. Only an OP-facing seat may reserve. The judge reads the policy file and the
 *  reservations as one list and signs nothing at all when that list is broken, so the joined list is checked here, before anything is written. */
export function reserveRestriction(input: {
  /** The policy file whose list the judge joins with the reservations. */
  readonly policyPath: string;
  readonly stateRoot: string;
  readonly name: string;
  readonly by: string;
  readonly why: string;
  readonly until: string;
  readonly now?: Date;
  readonly id?: string;
}): Restriction {
  const seat = input.by.trim();
  if (!isOpFaceSeat(seat)) throw new Error(`only a seat that acts as OP may reserve (got ${seat || 'empty'})`);
  const reason = input.why.trim();
  if (!reason) throw new Error('--why is required');
  const now = input.now ?? new Date();
  const untilMs = parseUntil(input.until, now);
  if (untilMs === null || !Number.isFinite(untilMs)) throw new Error(`invalid --until: ${input.until}`);
  if (untilMs <= now.getTime()) throw new Error('--until must be in the future');
  const scope = normalizeScope(input.name);
  const expires = new Date(untilMs).toISOString();
  const issuer = seat.toUpperCase();
  return locked(input.stateRoot, () => {
    const current = readRuntimeRestrictions(input.stateRoot).entries;
    const suffix = createHash('sha256').update(`${scope}\0${issuer}\0${expires}\0${current.length}`).digest('hex').slice(0, 8).toUpperCase();
    const id = (input.id?.trim() || `RES-${scope.replace(/[^A-Za-z0-9._-]/g, '-')}-${suffix}`);
    const entry: Restriction = { id, issuer, reason, scope, expires };
    let policy: readonly Restriction[];
    try { policy = parseRestrictions(readFileSync(input.policyPath, 'utf8')); } catch (e) { throw new Error(`nothing was reserved: the list in ${input.policyPath} cannot be read (${e instanceof Error ? e.message : String(e)})`); }
    const taken = [...policy, ...current].find(r => r.id.trim().toUpperCase() === id.toUpperCase());
    if (taken) throw new Error(`nothing was reserved: the id ${id} already stands for ${taken.scope} (by ${taken.issuer}, until ${taken.expires}) — leave --id out or give another one`);
    try { validateEntries([...policy, ...current, entry]); } catch (e) { throw new Error(`nothing was reserved: the list would no longer be readable (${e instanceof Error ? e.message : String(e)})`); }
    writeRuntimeRestrictions(input.stateRoot, [...current, entry]);
    return entry;
  });
}

/** Release a reservation from the runtime `restrictions` list. Only an OP-facing seat may release. */
export function releaseRestriction(input: {
  readonly stateRoot: string;
  readonly nameOrId: string;
  readonly by: string;
}): Restriction[] {
  const seat = input.by.trim();
  if (!isOpFaceSeat(seat)) throw new Error(`only a seat that acts as OP may release (got ${seat || 'empty'})`);
  const target = input.nameOrId.trim().toUpperCase();
  if (!target) throw new Error('name or id is required');
  const scopeTarget = target.includes(':') ? target : `CELL:${target}`;
  return locked(input.stateRoot, () => {
    const current = readRuntimeRestrictions(input.stateRoot).entries;
    const removed: Restriction[] = [];
    const kept: Restriction[] = [];
    for (const r of current) {
      if (r.id.toUpperCase() === target || r.scope.toUpperCase() === target || r.scope.toUpperCase() === scopeTarget) {
        removed.push(r);
      } else {
        kept.push(r);
      }
    }
    if (removed.length) writeRuntimeRestrictions(input.stateRoot, kept);
    return removed;
  });
}

/** List all restrictions (policy YAML + runtime) with who reserved each, why, until when, and whether active. */
export function listRestrictions(policyPath: string, opts?: { readonly stateRoot?: string; readonly now?: Date }): Array<Restriction & { readonly active: boolean }> {
  const nowMs = (opts?.now ?? new Date()).getTime();
  return loadRestrictionSnapshot(policyPath, opts).restrictions.map(r => ({ ...r, active: isRestrictionActive(r, nowMs) }));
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
