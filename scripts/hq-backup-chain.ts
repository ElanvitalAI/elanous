#!/usr/bin/env bun
// cell: DR-ESSENTIAL-BACKUP · owner(A): GUARDIAN · author OP(Claude) 12-13 · expires: 2027-03-31 (→ guardian graph node once the
// chain has a month of rows) · policy = graphs/policies/hq-backup-chain.yaml (one reader: this file).
// 대표 12-13 11:3x «해외 비상 가동 · 평소 필수 백업» · 11:5x «4시간 단위 소량 백업 + 하루 새벽 큰 백업 · 캐치업 시간 단축».
//
// Subcommands:
//   full | incr | tail          write one link (full = every tier-1/2 file · incr = changed since the previous link · tail = tier-1)
//   status [--json] [--alert] [--remote]   age per kind vs the RPO lines · --alert writes one fed-health row per violation
//   restore --target <stateDir> [--full latest|<id>] [--incr all|none|<id,…>] [--tail latest|none] [--max-age-h 48]
//           [--seat-state-to <dir>] [--hq-root-to <dir>] [--identity-file <f>] [--dry-run]
//           latest full → its incrementals in order (stops at a gap · never guessed) → newest tail · last line = JSON receipt
//   diff-state --restored <stateDir> [--hq <stateDir>] [--json]   ledger-by-ledger HQ vs a restore (rows · last record · files)
//
// Invariants: SQLite is read only through `.backup` copies (journal DELETE) · HQ ledgers are never written · secrets never enter a
// link (exclude globs) · a link counts only when its manifest and required archive are visible on that destination.
import { recoverMirror, recoveryPolicy, boundedCopy } from './hq-mirror-recovery.js';
import { resourceFacts } from '../src/kit/resource-facts/index.js';
import { resourceLedgerPath } from '../src/resource-ledger/resource-ledger.js';
import { loadGuardianBackupPlan } from './hq-survival-backup-graph.js';
import { readHqDeclaration, standbyOf } from '../src/hq/declaration.js';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, createReadStream, openSync, readSync, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
// Bun's built-in YAML — the trigger runs from the read-only reference tree (no node_modules).
const parseYaml = (text: string): unknown => Bun.YAML.parse(text);

// ───────────────────────────── policy (pure) ─────────────────────────────

export type LinkKind = 'full' | 'incr' | 'tail';
export interface ChainDestination { id: string; kind: 's3' | 'gcs' | 'local'; uri: string; enabled: boolean; kinds: LinkKind[] }
export interface ChainPolicy {
  lockRetryMin: number;
  rpo: { tailMin: number; incrMin: number; fullMin: number; p0AfterMin: number; realertMin: number; mirrorMin: number; mirrorP0Min: number };
  mirror: { ledger: string };
  schedule: { timeZone: string; fullCron: string; incrCron: string; tailCron: string; statusCron: string };
  chain: { maxIncrementals: number; tailMinIntervalMin: number };
  destinations: ChainDestination[];
  encryption: { recipientFile: string; identityVaultIds: string[] };
  sets: {
    graph: string;
    boxedFiles: string[];
    extra: { tier1Sqlite: string[]; tier1Paths: string[]; tier2Sqlite: string[]; tier2Paths: string[] };
    boardDirs: boolean;
    seatState: { root: string; maxAgeDays: number; keepMaxMb: number; keep: { dir: string; ext: string[] }[] };
    hostFacts: boolean;
    hqRootPaths: string[];
    memoryDirs: string[];
    excludeGlobs: string[];
    seatStateExcludeGlobs: string[];
  };
  manifest: { timeColumns: string[]; jsonlTimeKeys: string[] };
}

const fail = (m: string): never => { throw new Error(`hq-backup-chain policy: ${m}`); };
const num = (v: unknown, n: string): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(`${n} must be a positive number`));
const str = (v: unknown, n: string): string => (typeof v === 'string' && v.trim() ? v.trim() : fail(`${n} must be a non-empty string`));
const strs = (v: unknown, n: string): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x.trim())) fail(`${n} must be a string list`);
  return (v as string[]).map((x) => x.trim());
};
const rel = (p: string, n: string): string => (p.startsWith('/') || p.split('/').includes('..') ? fail(`${n} must be a relative path without ..: ${p}`) : p);
const KINDS: LinkKind[] = ['full', 'incr', 'tail'];

export function parseChainPolicy(text: string): ChainPolicy {
  const raw = parseYaml(text) as Record<string, any>;
  if (!raw || raw.version !== 1) fail('version 1 expected');
  const r = raw.rpo ?? {}; const s = raw.schedule ?? {}; const c = raw.chain ?? {}; const e = raw.encryption ?? {};
  const sets = raw.sets ?? {}; const x = sets.extra ?? {}; const m = raw.manifest ?? {};
  const destinations: ChainDestination[] = (Array.isArray(raw.destinations) ? raw.destinations : []).map((d: any, i: number) => {
    const kind = d?.kind;
    if (kind !== 's3' && kind !== 'gcs' && kind !== 'local') fail(`destinations[${i}].kind must be s3|gcs|local`);
    const enabled = d?.enabled === true;
    const uri = typeof d?.uri === 'string' ? d.uri.trim().replace(/\/+$/, '') : '';
    if (enabled && !uri) fail(`destinations[${i}] is enabled without a uri`);
    if (enabled && /elanvital-public|public/i.test(uri)) fail(`destinations[${i}] points at a public bucket`);
    if (enabled && kind === 's3' && !uri.startsWith('s3://')) fail(`destinations[${i}] s3 uri must start with s3://`);
    if (enabled && kind === 'gcs' && !uri.startsWith('gs://')) fail(`destinations[${i}] gcs uri must start with gs://`);
    const kinds = strs(d?.kinds, `destinations[${i}].kinds`);
    if (kinds.some((k) => !KINDS.includes(k as LinkKind))) fail(`destinations[${i}].kinds must be full|incr|tail`);
    return { id: str(d?.id, `destinations[${i}].id`), kind, uri, enabled, kinds: (kinds.length ? kinds : KINDS) as LinkKind[] };
  });
  const rec = destinations.find((d) => d.enabled);
  if (!rec) fail('at least one enabled destination');
  if (KINDS.some((k) => !rec!.kinds.includes(k))) fail('the record destination (first enabled) must take full, incr and tail');
  return {
    lockRetryMin: num(raw.lock?.retry_after_min, 'lock.retry_after_min'),
    rpo: { tailMin: num(r.tail_min, 'rpo.tail_min'), incrMin: num(r.incr_min, 'rpo.incr_min'), fullMin: num(r.full_min, 'rpo.full_min'), p0AfterMin: num(r.p0_after_min, 'rpo.p0_after_min'), realertMin: num(r.realert_min, 'rpo.realert_min'), mirrorMin: num(r.mirror_min, 'rpo.mirror_min'), mirrorP0Min: num(r.mirror_p0_min, 'rpo.mirror_p0_min') },
    mirror: { ledger: rel(str(raw.mirror?.ledger, 'mirror.ledger'), 'mirror.ledger') },
    schedule: { timeZone: str(s.time_zone, 'schedule.time_zone'), fullCron: str(s.full_cron, 'schedule.full_cron'), incrCron: str(s.incr_cron, 'schedule.incr_cron'), tailCron: str(s.tail_cron, 'schedule.tail_cron'), statusCron: str(s.status_cron, 'schedule.status_cron') },
    chain: { maxIncrementals: num(c.max_incrementals, 'chain.max_incrementals'), tailMinIntervalMin: num(c.tail_min_interval_min, 'chain.tail_min_interval_min') },
    destinations,
    encryption: { recipientFile: rel(str(e.recipient_file, 'encryption.recipient_file'), 'encryption.recipient_file'), identityVaultIds: strs(e.identity_vault_ids, 'encryption.identity_vault_ids') },
    sets: {
      graph: rel(str(sets.graph, 'sets.graph'), 'sets.graph'),
      boxedFiles: strs(sets.boxed_files, 'sets.boxed_files').map((p) => rel(p, 'sets.boxed_files')),
      extra: {
        tier1Sqlite: strs(x.tier1_sqlite, 'sets.extra.tier1_sqlite').map((p) => rel(p, 'sets.extra')),
        tier1Paths: strs(x.tier1_paths, 'sets.extra.tier1_paths').map((p) => rel(p, 'sets.extra')),
        tier2Sqlite: strs(x.tier2_sqlite, 'sets.extra.tier2_sqlite').map((p) => rel(p, 'sets.extra')),
        tier2Paths: strs(x.tier2_paths, 'sets.extra.tier2_paths').map((p) => rel(p, 'sets.extra')),
      },
      boardDirs: sets.board_dirs === true,
      seatState: { root: rel(str(sets.seat_state?.root, 'sets.seat_state.root'), 'sets.seat_state.root'), maxAgeDays: num(sets.seat_state?.max_age_days, 'sets.seat_state.max_age_days'),
        keepMaxMb: num(sets.seat_state?.keep_max_mb ?? 5, 'sets.seat_state.keep_max_mb'), keep: parseKeep(sets.seat_state?.keep) },
      hostFacts: sets.host_facts === true,
      hqRootPaths: strs(sets.hq_root_paths, 'sets.hq_root_paths').map((p) => rel(p, 'sets.hq_root_paths')),
      memoryDirs: strs(sets.memory_dirs, 'sets.memory_dirs').map((p) => rel(p, 'sets.memory_dirs')),
      excludeGlobs: strs(sets.exclude_globs, 'sets.exclude_globs'),
      seatStateExcludeGlobs: strs(sets.seat_state_exclude_globs, 'sets.seat_state_exclude_globs'),
    },
    manifest: { timeColumns: strs(m.time_columns, 'manifest.time_columns'), jsonlTimeKeys: strs(m.jsonl_time_keys, 'manifest.jsonl_time_keys') },
  };
}

/** Directory patterns and extensions reach a shell `find`, so only plain words, `*` and `/` pass. */
function parseKeep(raw: unknown): { dir: string; ext: string[] }[] {
  return (Array.isArray(raw) ? raw : []).map((r: { dir?: unknown; ext?: unknown }) => {
    const dir = str(r?.dir, 'sets.seat_state.keep.dir'); const ext = strs(r?.ext, 'sets.seat_state.keep.ext');
    if (!/^(?:\.|[\w*-]+(?:\/[\w*-]+)*)$/.test(dir) || !ext.length || ext.some((e) => !/^[a-z0-9]+$/.test(e))) throw new Error(`invalid sets.seat_state.keep: ${dir}`);
    return { dir, ext };
  });
}

const SECRET_WORD = /token|key|secret|password|auth|credential|cookie|bearer/i;
/** A config copy that is safe to read after a restore: values under a secret-looking name and long opaque strings are replaced. */
export function redactConfig(v: unknown, name = ''): unknown {
  if (Array.isArray(v)) return v.map((x) => redactConfig(x, name));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactConfig(x, SECRET_WORD.test(name) ? name : k)]));
  return typeof v === 'string' && (SECRET_WORD.test(name) || (v.length > 40 && /^[\w\-.=+/]+$/.test(v))) ? '<redacted>' : v;
}

export type Tier = 't1' | 't2';
export interface SetItem { path: string; tier: Tier; kind: 'sqlite' | 'path' }

/** Tier-1/2 items: the guardian backup graph (tags t1/t2 · sqlite/path) ⊕ policy extras ⊕ the current/previous board dirs. */
export function resolveSets(policy: ChainPolicy, graphYaml: string, boardPointerJson: string | null): SetItem[] {
  const out = new Map<string, SetItem>();
  const add = (path: string, tier: Tier, kind: SetItem['kind']) => {
    const prev = out.get(path);
    if (!prev || (prev.tier === 't2' && tier === 't1')) out.set(path, { path, tier, kind });
  };
  const graph = parseYaml(graphYaml) as { entries?: Array<{ path?: unknown; tags?: unknown }> };
  for (const e of graph?.entries ?? []) {
    if (typeof e?.path !== 'string' || !Array.isArray(e.tags) || !e.tags.includes('backup')) continue;
    const tier: Tier | null = e.tags.includes('t1') ? 't1' : e.tags.includes('t2') ? 't2' : null;
    if (tier) add(rel(e.path, 'graph entry'), tier, e.tags.includes('sqlite') ? 'sqlite' : 'path');
  }
  const x = policy.sets.extra;
  x.tier1Sqlite.forEach((p) => add(p, 't1', 'sqlite'));
  x.tier1Paths.forEach((p) => add(p, 't1', 'path'));
  x.tier2Sqlite.forEach((p) => add(p, 't2', 'sqlite'));
  x.tier2Paths.forEach((p) => add(p, 't2', 'path'));
  if (policy.sets.boardDirs && boardPointerJson) {
    try {
      const b = JSON.parse(boardPointerJson) as { current?: unknown; previous?: unknown };
      for (const v of [b.current, b.previous]) if (typeof v === 'string' && /^[0-9][0-9A-Za-z.-]*$/.test(v)) add(`release/${v}`, 't1', 'path');
    } catch { /* a broken pointer adds no guessed board dir */ }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** fnmatch-lite: `*` within one segment, matched against every path segment (rsync-style excludes) · a glob with `/` matches that run of segments. */
export function excludedBy(relPath: string, globs: readonly string[]): boolean {
  const segs = relPath.split('/');
  return globs.some((g) => {
    const re = new RegExp('^' + g.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
    const n = g.split('/').length;
    return segs.some((_, i) => i + n <= segs.length && re.test(segs.slice(i, i + n).join('/')));
  });
}

// ───────────────────────────── chain (pure) ─────────────────────────────

export interface LedgerStamp { path: string; tier: Tier; kind: 'sqlite' | 'path'; present: boolean; lastRecordAt: string | null; rows: number | null; files: number }
export interface Manifest {
  schema: 'hq-backup-chain-manifest@1';
  kind: LinkKind; id: string; seq: number; base_full: string | null; prev: string | null;
  createdAt: string; created_kst: string; host: string; hq_holder: string | null; lease_gen: number | null;
  files: number; changed: string[]; deleted: string[];
  sqlite: Array<{ path: string; rows_hint: number | null; quick_check: string }>;
  msg_last_id: number | null; features_rows: number | null;
  ledgers: LedgerStamp[];
  missing_boxed_files?: string[];
  archive: string | null; bytes: number; sha256: string | null;
  /** tail only: the tier-1 roots it snapshots and every file it holds (restore removes what the HQ deleted since). */
  t1_roots?: string[]; t1_files?: string[];
}
export interface Latest { full: string | null; incr: string[]; tail: string | null; updated_kst: string; full_at?: string; incr_at?: string; tail_at?: string; tail_checked_at?: string }

/** A full when asked, when there is no chain, or when the chain already holds max incrementals (the chain resets). */
export function nextLinkKind(asked: 'full' | 'incr', latest: Pick<Latest, 'full' | 'incr'> | null, maxIncrementals: number): 'full' | 'incr' {
  if (asked === 'full' || !latest?.full) return 'full';
  return latest.incr.length >= maxIncrementals ? 'full' : 'incr';
}

export function mergePending(p: { changed: string[]; deleted: string[] }, changed: readonly string[], deleted: readonly string[]) {
  const c = new Set(p.changed); const d = new Set(p.deleted);
  for (const x of changed) { c.add(x); d.delete(x); }
  for (const x of deleted) { d.add(x); c.delete(x); }
  return { changed: [...c].sort(), deleted: [...d].sort() };
}

export interface RestorePlan { full: Manifest; incr: Manifest[]; tail: Manifest | null; gaps: string[] }

/**
 * Full → incrementals of that full in seq order → newest tail newer than the last applied link. The chain stops at the first gap
 * (missing seq · prev mismatch · not selected) — later incrementals are reported, never applied (no guessed joins).
 */
export function planRestore(full: Manifest, incs: readonly Manifest[], tails: readonly Manifest[], opts: { incr: 'all' | 'none' | string[]; tail: boolean; expected?: readonly string[] }): RestorePlan {
  const gaps: string[] = [];
  const mine = incs.filter((m) => m.kind === 'incr' && m.base_full === full.id).sort((a, b) => a.seq - b.seq);
  const chosen: Manifest[] = [];
  let prev = full.id; let want = 1; let stopped = false;
  for (const m of mine) {
    const selected = opts.incr === 'all' || (Array.isArray(opts.incr) && opts.incr.includes(m.id));
    if (stopped) { gaps.push(`after-gap:${m.id}`); continue; }
    if (opts.incr === 'none') { gaps.push(`not-applied:${m.id}`); stopped = true; continue; }
    if (m.seq !== want) { gaps.push(`missing-seq:${full.id}#${want}`); gaps.push(`after-gap:${m.id}`); stopped = true; continue; }
    if (m.prev !== prev) { gaps.push(`prev-mismatch:${m.id}`); stopped = true; continue; }
    if (!selected) { gaps.push(`not-applied:${m.id}`); stopped = true; continue; }
    chosen.push(m); prev = m.id; want++;
  }
  // LATEST names the chain — an incremental it lists whose MANIFEST never arrived is a gap even when it is the last one.
  if (!stopped && opts.expected && opts.incr !== 'none' && chosen.length < opts.expected.length) { gaps.push(`missing-manifest:${opts.expected[chosen.length]}`); stopped = true; }
  const lastAt = Date.parse((chosen[chosen.length - 1] ?? full).createdAt);
  const newest = opts.tail ? [...tails].filter((t) => Date.parse(t.createdAt) > lastAt).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0] ?? null : null;
  // a broken chain (missing · mismatched link) is never papered over by a tail — the restore stops where the chain stopped.
  const broken = gaps.some((g) => !g.startsWith('not-applied:') && !g.startsWith('after-gap:'));
  if (newest && broken) gaps.push(`tail-not-applied:${newest.id}`);
  return { full, incr: chosen, tail: broken ? null : newest, gaps };
}

/** Files under the tail's tier-1 roots that the tail does not hold were deleted at the HQ after the earlier links — remove them. */
export function tailPrune(restoredFiles: readonly string[], roots: readonly string[], tailFiles: readonly string[]): string[] {
  const keep = new Set(tailFiles);
  return restoredFiles.filter((f) => roots.some((r) => f === r || f.startsWith(r + '/')) && !keep.has(f));
}

/** Re-alert when the window passed, or when the severity rose (P1 → P0). A stamp is «<ms> <severity>» (a bare ms = P1). */
export function alertDue(stamp: string | null, severity: 'P0' | 'P1', nowMs: number, realertMin: number): boolean {
  if (!stamp) return true;
  const [ms, sev] = stamp.trim().split(/\s+/);
  const at = Number(ms);
  if (!Number.isFinite(at) || nowMs - at >= realertMin * 60000) return true;
  return severity === 'P0' && sev !== 'P0';
}

/** For each ledger, the newest «last record time» across the links that were actually applied. */
export function catchUpFrom(plan: RestorePlan): Array<{ path: string; tier: Tier; lastRecordAt: string | null; from: string }> {
  const order = [plan.full, ...plan.incr, ...(plan.tail ? [plan.tail] : [])];
  const out = new Map<string, { path: string; tier: Tier; lastRecordAt: string | null; from: string }>();
  for (const m of order) for (const l of m.ledgers) {
    const cur = out.get(l.path);
    if (!cur || (l.lastRecordAt && (!cur.lastRecordAt || l.lastRecordAt > cur.lastRecordAt))) out.set(l.path, { path: l.path, tier: l.tier, lastRecordAt: l.lastRecordAt ?? cur?.lastRecordAt ?? null, from: m.id });
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The LATEST a copy destination may carry: only links that are really on it (G2-①: the example-project copy pointed at a tail it
 * never received). held = what this destination actually holds; timestamps follow the held ids.
 */
export interface Held { full: string | null; incr: string[]; tail: string | null; full_at?: string; incr_at?: string; tail_at?: string }
export function markHeld(h: Held, kind: LinkKind, id: string, at: string, baseFull: string | null, seq: number, prev: string | null): Held {
  if (kind === 'full') return { ...h, full: id, incr: [], full_at: at, incr_at: undefined };
  if (kind === 'incr') return baseFull && baseFull === h.full && seq === h.incr.length + 1 && prev === (h.incr.at(-1) ?? h.full) && !h.incr.includes(id) ? { ...h, incr: [...h.incr, id], incr_at: at } : h;
  return { ...h, tail: id, tail_at: at };
}
export function pointerFor(latest: Latest, h: Held): Latest {
  return { ...latest, full: h.full, incr: [...h.incr], tail: h.tail, full_at: h.full_at, incr_at: h.incr_at, tail_at: h.tail_at, tail_checked_at: h.tail && h.tail === latest.tail ? latest.tail_checked_at : undefined };
}

export interface Violation { kind: LinkKind; ageMin: number | null; limitMin: number; severity: 'P0' | 'P1' }
/** Ages per kind: a full also refreshes incr and tail (it holds both tiers); an unchanged tail check refreshes tail. */
export function backupAges(l: Latest | null, nowMs: number): Record<LinkKind, number | null> {
  const t = (v?: string) => (v ? Date.parse(v) : NaN);
  const newest = (...v: number[]) => { const f = v.filter(Number.isFinite); return f.length ? Math.max(...f) : null; };
  const age = (ms: number | null) => (ms === null ? null : Math.max(0, Math.round((nowMs - ms) / 60000)));
  const full = newest(t(l?.full_at)); const incr = newest(t(l?.incr_at), t(l?.full_at));
  return { full: age(full), incr: age(incr), tail: age(newest(t(l?.tail_at), t(l?.tail_checked_at), t(l?.incr_at), t(l?.full_at))) };
}
/**
 * One number for every kind of copy: how old is the newest copy HQ can come back from. The critical ledgers (tier 1: mail, cells,
 * claims) ride on every link and on the warm mirror; the whole state only on a full or an incremental.
 */
export function recoverable(ages: Record<LinkKind, number | null>, mirrorAge: number | null): { criticalMin: number | null; criticalFrom: string; wholeMin: number | null } {
  const off = ages.tail; const mirror = mirrorAge !== null && (off === null || mirrorAge <= off);
  return { criticalMin: mirror ? mirrorAge : off, criticalFrom: mirror ? 'mirror' : off === null ? 'none' : 'offsite', wholeMin: ages.incr };
}
export function rpoViolations(ages: Record<LinkKind, number | null>, rpo: ChainPolicy['rpo']): Violation[] {
  const lim: Record<LinkKind, number> = { tail: rpo.tailMin, incr: rpo.incrMin, full: rpo.fullMin };
  return KINDS.filter((k) => ages[k] === null || ages[k]! > lim[k]).map((k) => ({ kind: k, ageMin: ages[k], limitMin: lim[k], severity: ages[k] === null || ages[k]! > rpo.p0AfterMin ? 'P0' : 'P1' }));
}

/**
 * Warm-mirror age from the hq-survival-backup ledger: the newest t1 row whose detail says `mirror=applied` — applied at its start
 * (ts · KST YYYYMMDD-HHMMSS) + its seconds. `exit 0` rows without `mirror=applied` (skipped · refused) never count.
 */
export function mirrorAgeMin(ledgerText: string, nowMs: number): number | null {
  let best: number | null = null;
  for (const line of ledgerText.split('\n')) {
    const c = line.split('\t');
    if (c[1] !== 't1' || !/^(OK|SAME-CONTENT-APPLIED)$/.test(c[3] ?? '') || !/mirror=applied/.test(line)) continue;
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?$/.exec(c[0]);
    if (!m) continue;
    const at = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5], +m[6]) + (Number(c[4]) || 0) * 1000;
    if (best === null || at > best) best = at;
  }
  return best === null ? null : Math.max(0, Math.round((nowMs - best) / 60000));
}
export function mirrorViolation(ageMin: number | null, rpo: ChainPolicy['rpo']): { kind: 'mirror'; ageMin: number | null; limitMin: number; severity: 'P0' | 'P1' } | null {
  if (ageMin !== null && ageMin <= rpo.mirrorMin) return null;
  return { kind: 'mirror', ageMin, limitMin: rpo.mirrorMin, severity: ageMin === null || ageMin > rpo.mirrorP0Min ? 'P0' : 'P1' };
}

/** epoch s / ms / ISO → ms; anything else → null. Values past now+1d are ignored (bad clocks · future deadlines). */
export function parseTimeValue(v: unknown, nowMs: number): number | null {
  let ms: number | null = null;
  if (typeof v === 'number' && Number.isFinite(v)) ms = v > 1e14 ? v / 1000 : v > 1e11 ? v : v > 1e9 ? v * 1000 : null;
  else if (typeof v === 'string' && v.trim()) {
    if (/^\d+(\.\d+)?$/.test(v.trim())) return parseTimeValue(Number(v), nowMs);
    const p = Date.parse(v); ms = Number.isFinite(p) ? p : null;
  }
  if (ms === null || ms < Date.UTC(2020, 0, 1) || ms > nowMs + 86400000) return null;
  return ms;
}

/** rsync --itemize-changes '%i %n' → changed files and deletions (paths relative to the rsync destination). */
export function parseItemize(out: string): { changed: string[]; deleted: string[] } {
  const changed: string[] = []; const deleted: string[] = [];
  for (const line of out.split('\n')) {
    if (line.startsWith('*deleting ')) { const p = line.slice(10).trim(); if (p && !p.endsWith('/')) deleted.push(p); continue; }
    // a content transfer is `>f…` (or `cf`/`hf` for a local create) — attribute-only lines (`.f..t…`) are not changes
    const m = /^([>ch]f[^ ]*) (.+)$/.exec(line);
    if (m) changed.push(m[2]);
  }
  return { changed, deleted };
}

export const kstId = (ms: number) => new Date(ms + 9 * 3600000).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
export const kstText = (ms: number) => new Date(ms + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 16);

// ───────────────────────────── runtime ─────────────────────────────

const HOME = homedir();
const REPO = resolve(dirname(new URL(import.meta.url).pathname), '..');
const SRC = process.env.HQ_CHAIN_SRC ?? join(HOME, '.elanous');
// The HQ root = the seat-state parent (resource-facts defaults · the one place allowed to spell it). The bucket copy of this tool
// (a cloud HQ restoring before any landing) has no src/ — restore never needs the HQ root, so it stays unset there.
const SEAT_SEGMENTS: readonly string[] | null = await import('../src/kit/resource-facts/defaults.js').then((m) => m.DEFAULT_SEAT_STATE_SEGMENTS as readonly string[]).catch(() => null);
const HQROOT = process.env.HQ_CHAIN_HQ ?? (SEAT_SEGMENTS ? join(HOME, ...SEAT_SEGMENTS.slice(0, -1)) : join(HOME, '.hq-root-unknown'));
const WORK = process.env.HQ_CHAIN_WORK ?? join(HOME, '.elanous-hq-survival-stage', 'chain');
const POLICY_FILE = process.env.HQ_CHAIN_POLICY ?? join(REPO, 'graphs/policies/hq-backup-chain.yaml');
const LEDGER = process.env.HQ_CHAIN_LEDGER ?? join(HQROOT, 'seat-state/RES/evidence/hq-backup/CHAIN.tsv');
const DEST_OVERRIDE = process.env.HQ_CHAIN_DEST; // test universe: local:<dir>
const STAGE = join(WORK, 'stage');
const STATE = join(WORK, 'state');

function sh(cmd: string, args: string[], o: { cwd?: string; allowFail?: boolean; timeoutMs?: number } = {}) {
  const r = spawnSync(cmd, args, { cwd: o.cwd, timeout: o.timeoutMs, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  const res = { code: r.status ?? 1, out: r.stdout ?? '', err: (r.stderr ?? '') + (r.error ? String(r.error) : '') };
  if (res.code !== 0 && !o.allowFail) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} … rc=${res.code}: ${res.err.slice(0, 300)}`);
  return res;
}
const bash = (s: string, allowFail = false) => sh('bash', ['-o', 'pipefail', '-c', s], { allowFail });
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const readJson = <T>(f: string, d: T): T => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return d; } };
const writeJson = (f: string, v: unknown) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f + '.tmp', JSON.stringify(v, null, 1)); renameSync(f + '.tmp', f); };

function loadPolicy(): ChainPolicy {
  const p = parseChainPolicy(readFileSync(POLICY_FILE, 'utf8'));
  // test universe: «local:<record>[,local:<secondary full copy>]»
  // `local:<dir>` · the 2nd+ take full only (a copy like s3) unless suffixed `@chain` (a whole-chain copy like the example-project bucket)
  if (DEST_OVERRIDE?.startsWith('local:')) p.destinations = DEST_OVERRIDE.split(',').map((d, i) => { const chain = d.endsWith('@chain'); return { id: i ? `override${i}` : 'override', kind: 'local' as const, uri: d.slice(6).replace(/@chain$/, ''), enabled: true, kinds: i && !chain ? (['full'] as LinkKind[]) : KINDS }; });
  return p;
}
const graphFile = (p: ChainPolicy) => process.env.HQ_CHAIN_GRAPH ?? join(REPO, p.sets.graph);
const recordDest = (p: ChainPolicy) => p.destinations.find((d) => d.enabled)!;

// GCP identity: never chosen here — gcloud reads CLOUDSDK_CONFIG / CLOUDSDK_CORE_ACCOUNT from the environment the trigger gives it
// (HQ: the automation service account via the ops shim · a cloud VM: its own SA). No account name lives in this file or its policy.
function destPut(d: ChainDestination, local: string, key: string) {
  if (d.kind === 'local') { mkdirSync(dirname(join(d.uri, key)), { recursive: true }); sh('cp', [local, join(d.uri, key)]); return; }
  if (d.kind === 's3') { sh('aws', ['s3', 'cp', '--only-show-errors', '--sse', 'AES256', local, `${d.uri}/${key}`]); return; }
  sh('gcloud', ['storage', 'cp', '--quiet', local, `${d.uri}/${key}`]);
}
function destGet(d: ChainDestination, key: string, local: string) {
  mkdirSync(dirname(local), { recursive: true });
  if (d.kind === 'local') { sh('cp', [join(d.uri, key), local]); return; }
  if (d.kind === 's3') { sh('aws', ['s3', 'cp', '--only-show-errors', `${d.uri}/${key}`, local]); return; }
  sh('gcloud', ['storage', 'cp', '--quiet', `${d.uri}/${key}`, local]);
}
/** Names directly under prefix (dirs without trailing slash). */
function destList(d: ChainDestination, prefix: string): string[] {
  if (d.kind === 'local') { const dir = join(d.uri, prefix); return existsSync(dir) ? readdirSync(dir) : []; }
  if (d.kind === 's3') {
    const r = sh('aws', ['s3', 'ls', `${d.uri}/${prefix}/`], { allowFail: true });
    return r.out.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => (l.startsWith('PRE ') ? l.slice(4).replace(/\/$/, '') : l.split(/\s+/).slice(3).join(' '))).filter(Boolean);
  }
  const r = sh('gcloud', ['storage', 'ls', `${d.uri}/${prefix}/`], { allowFail: true });
  return r.out.split('\n').map((l) => l.trim().replace(/\/$/, '').split('/').pop() ?? '').filter(Boolean);
}

function sha256File(f: string): Promise<string> {
  return new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(f).on('data', (c) => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', no); });
}
function walk(root: string, r = ''): string[] {
  const dir = join(root, r); if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = r ? `${r}/${name}` : name; const st = lstatSync(join(root, p));
    if (st.isDirectory()) out.push(...walk(root, p)); else if (st.isFile()) out.push(p);
  }
  return out;
}

function sqliteStamp(file: string, cols: readonly string[], nowMs: number): { lastRecordAt: string | null; rows: number } {
  const lower = new Set(cols.map((c) => c.toLowerCase()));
  const tables = sh('sqlite3', ['-readonly', file, "select name from sqlite_master where type='table' and name not like 'sqlite_%'"], { allowFail: true }).out.split('\n').filter(Boolean);
  let best: number | null = null; let rows = 0;
  for (const t of tables) {
    const colsOf = sh('sqlite3', ['-readonly', file, `select name from pragma_table_info('${t.replace(/'/g, "''")}')`], { allowFail: true }).out.split('\n').filter((c) => lower.has(c.toLowerCase()));
    const sel = ['count(*)', ...colsOf.map((c) => `max("${c.replace(/"/g, '""')}")`)].join(',');
    const r = sh('sqlite3', ['-readonly', '-separator', '\t', file, `select ${sel} from "${t.replace(/"/g, '""')}"`], { allowFail: true }).out.trim().split('\t');
    rows += Number(r[0]) || 0;
    for (const v of r.slice(1)) { const ms = parseTimeValue(v, nowMs); if (ms !== null && (best === null || ms > best)) best = ms; }
  }
  return { lastRecordAt: best === null ? null : new Date(best).toISOString(), rows };
}
function pathStamp(root: string, p: string, keys: readonly string[], nowMs: number, exclude: readonly string[]): { lastRecordAt: string | null; files: number } {
  const abs = join(root, p); if (!existsSync(abs)) return { lastRecordAt: null, files: 0 };
  const files = lstatSync(abs).isDirectory() ? walk(abs).filter((f) => !excludedBy(`${p}/${f}`, [...exclude, '*.db', '*.sqlite'])).map((f) => join(abs, f)) : [abs];
  let best: number | null = null;
  for (const f of files) {
    let ms: number | null = null;
    if (f.endsWith('.jsonl')) {
      const size = statSync(f).size; const n = Math.min(size, 65536); const buf = Buffer.alloc(n); const fd = openSync(f, 'r');
      try { readSync(fd, buf, 0, n, size - n); } finally { closeSync(fd); }
      const tail = buf.toString('utf8');
      const last = tail.trimEnd().split('\n').pop();
      try { const o = JSON.parse(last ?? '') as Record<string, unknown>; for (const k of keys) { const v = parseTimeValue(o[k], nowMs); if (v !== null) { ms = v; break; } } } catch { /* mtime */ }
    }
    if (ms === null) ms = statSync(f).mtimeMs;
    if (best === null || ms > best) best = ms;
  }
  return { lastRecordAt: best === null ? null : new Date(best).toISOString(), files: files.length };
}
function stampItems(root: string, items: SetItem[], policy: ChainPolicy, nowMs: number): LedgerStamp[] {
  return items.map((it) => {
    const abs = join(root, it.path); const present = existsSync(abs);
    if (!present) return { path: it.path, tier: it.tier, kind: it.kind, present, lastRecordAt: null, rows: null, files: 0 };
    if (it.kind === 'sqlite') { const s = sqliteStamp(abs, policy.manifest.timeColumns, nowMs); return { path: it.path, tier: it.tier, kind: it.kind, present, lastRecordAt: s.lastRecordAt, rows: s.rows, files: 1 }; }
    const s = pathStamp(root, it.path, policy.manifest.jsonlTimeKeys, nowMs, policy.sets.excludeGlobs);
    return { path: it.path, tier: it.tier, kind: it.kind, present, lastRecordAt: s.lastRecordAt, rows: null, files: s.files };
  });
}
const scalar = (db: string, sql: string): number | null => { if (!existsSync(db)) return null; const r = sh('sqlite3', ['-readonly', db, sql], { allowFail: true }); const n = Number(r.out.trim()); return r.code === 0 && r.out.trim() !== '' && Number.isFinite(n) ? n : null; };

/** ledger row (DR-1213 INTERFACES §2): ts_kst kind id base_full bytes sec rc msg_last_id note */
function ledgerRow(kind: string, id: string, baseFull: string, bytes: number, sec: number, rc: string, msgLast: number | null, note: string) {
  mkdirSync(dirname(LEDGER), { recursive: true });
  if (!existsSync(LEDGER)) writeFileSync(LEDGER, 'ts_kst\tkind\tid\tbase_full\tbytes\tsec\trc\tmsg_last_id\tnote\n');
  appendFileSync(LEDGER, [kstText(Date.now()), kind, id, baseFull, String(bytes), String(sec), rc, msgLast === null ? '-' : String(msgLast), note].map((c) => c.replace(/[\t\n]/g, ' ')).join('\t') + '\n');
}

/** One fed-health row (FED-HEALTH-JOINT-LEDGER) · falls back to mail to GUARDIAN while that door is not installed. P0 → telegram. */
function alert(subject: string, severity: 'P0' | 'P1', body: string, metric: string | null, realertMin: number) {
  // One stamp per required delivery, written only after that delivery succeeded: the fed-health row (`alert-<s>`) and, for P0,
  // the telegram (`alert-<s>.tg`). A missing delivery is retried on the next run; the mail fallback (`.mail`) never stands in for
  // the ledger row — it only tells GUARDIAN while the row keeps being retried.
  const f = join(STATE, `alert-${subject}`); const now = Date.now();
  const stampOf = (x: string) => (existsSync(x) ? readFileSync(x, 'utf8') : null);
  const stamp = (x: string) => { mkdirSync(STATE, { recursive: true }); writeFileSync(x, `${Date.now()} ${severity}`); };
  const fedDue = alertDue(stampOf(f), severity, now, realertMin);
  const tgDue = severity === 'P0' && alertDue(stampOf(f + '.tg'), 'P0', now, realertMin);
  if (!fedDue && !tgDue) return 'deduped';
  if (process.env.HQ_CHAIN_NO_ALERT === '1') return 'suppressed';
  let result = 'fed-health';
  if (fedDue) {
    const args = ['fed', 'health', 'post', 'escalate', '--from', 'GUARDIAN', '--to', 'OP', '--subject', subject, '--class', 'hq-backup', '--severity', severity, '--owner', 'GUARDIAN', '--body', body, '--ref', 'graphs/policies/hq-backup-chain.yaml'];
    if (metric) args.push('--metric', metric);
    if (sh('eln', args, { allowFail: true }).code !== 0) {
      const mailed = alertDue(stampOf(f + '.mail'), severity, now, realertMin)
        && sh('eln', ['msg', 'post', '--from', 'OP', '--to', 'GUARDIAN', '--kind', 'coord', '--body', `[hq-backup-chain ${severity}] ${subject} · ${body}`], { allowFail: true }).code === 0;
      if (mailed) stamp(f + '.mail');
      result = mailed ? 'mail(GUARDIAN)+fed-retry' : 'send-failed';
    } else stamp(f);
  }
  if (tgDue) {
    if (sh('eln', ['fed', 'health', 'telegram'], { allowFail: true }).code !== 0) return result + '+telegram-retry';
    stamp(f + '.tg');
    if (result !== 'fed-health') return result + '+telegram';
  }
  return result;
}

/** Publish a link only after both of its required objects are visible. */
function putLink(d: ChainDestination, m: Manifest, manifestFile: string, archiveFile: string | null) {
  const prefix = `${m.kind}/${m.id}`;
  if (m.archive) {
    if (!archiveFile) throw new Error(`missing local archive for ${prefix}`);
    destPut(d, archiveFile, `${prefix}/${m.archive}`);
  }
  destPut(d, manifestFile, `${prefix}/MANIFEST.json`);
  const names = destList(d, prefix);
  if (!names.includes('MANIFEST.json') || (m.archive && !names.includes(m.archive))) {
    throw new Error(`incomplete upload on ${d.id}: ${prefix}`);
  }
}

function queueCopy(d: ChainDestination, m: Manifest, mf: string, arch: string) {
  const dir = join(WORK, 'copy-retry', d.id, m.kind, m.id);
  const temp = `${dir}.pending-${process.pid}`;
  mkdirSync(temp, { recursive: true });
  try {
    if (m.archive) linkSync(arch, join(temp, m.archive));
    linkSync(mf, join(temp, 'MANIFEST.json'));
    renameSync(temp, dir);
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

/** Retain each failed full. Incrementals wait for their exact predecessor on this destination. */
function retryCopies(policy: ChainPolicy, rec: ChainDestination, latest: Latest) {
  for (const d of policy.destinations.filter((x) => x.enabled && x !== rec)) {
    let held = readHeld(d.id);
    // Older writers could append I2 while I1 was absent. Trim their state to the known record prefix.
    if (held.full === latest.full && held.full) {
      const mismatch = held.incr.findIndex((id, i) => id !== latest.incr[i]);
      if (mismatch !== -1) {
        held = { ...held, incr: held.incr.slice(0, mismatch), incr_at: undefined };
        writeJson(heldFile(d.id), held);
      }
    }
    let fetchFailure: { id: string; at: string; error: string } | null = null;
    if (d.kinds.includes('incr') && held.full && held.full === latest.full) {
      for (const id of latest.incr.slice(held.incr.length)) {
        const path = join(WORK, 'copy-retry', d.id, 'incr', id);
        if (existsSync(join(path, 'MANIFEST.json'))) continue;
        const download = join(WORK, `copy-fetch-${process.pid}`);
        try {
          const mf = join(download, 'MANIFEST.json');
          destGet(rec, `incr/${id}/MANIFEST.json`, mf);
          const m = readJson<Manifest | null>(mf, null);
          if (m?.id !== id || m.kind !== 'incr' || m.base_full !== held.full) throw new Error('invalid record manifest');
          const arch = join(download, 'archive');
          if (m.archive) destGet(rec, `incr/${id}/${m.archive}`, arch);
          queueCopy(d, m, mf, arch);
        } catch (e) {
          const error = String(e).slice(0, 160);
          fetchFailure = { id, at: new Date().toISOString(), error };
          copyState(d.id, 'incr', fetchFailure);
          ledgerRow('incr', id, held.full, 0, 0, 'COPY-FAIL', null, `${d.id} record fetch: ${error}`);
          break;
        } finally { rmSync(download, { recursive: true, force: true }); }
      }
    }
    for (const kind of KINDS.filter((k) => d.kinds.includes(k))) {
      const dir = join(WORK, 'copy-retry', d.id, kind);
      if (!existsSync(dir)) continue;
      const queued = readdirSync(dir).filter((id) => !id.includes('.pending-')).map((id) => {
        const path = join(dir, id);
        return { path, manifest: readJson<Manifest | null>(join(path, 'MANIFEST.json'), null) };
      });
      queued.sort((a, b) => (a.manifest?.seq ?? 0) - (b.manifest?.seq ?? 0)
        || (a.manifest?.createdAt ?? '').localeCompare(b.manifest?.createdAt ?? ''));
      let failure = kind === 'incr' ? fetchFailure : null;
      for (const { path, manifest: m } of queued) {
        try {
          if (!m || m.kind !== kind || path !== join(dir, m.id)) throw new Error('invalid retry manifest');
          const next = markHeld(held, kind, m.id, m.createdAt, m.base_full, m.seq, m.prev);
          const superseded = kind === 'incr' && (held.incr.includes(m.id)
            || (held.full !== m.base_full && !!held.full_at && held.full_at > m.createdAt));
          if (superseded) { rmSync(path, { recursive: true, force: true }); continue; }
          if (kind === 'incr' && next === held) throw new Error('waiting for contiguous predecessor');
          if (kind === 'tail' && held.full_at && held.full_at > m.createdAt) {
            rmSync(path, { recursive: true, force: true }); continue;
          }
          if (kind === 'tail' && (!held.full || m.base_full !== held.full
            || (held.full === latest.full && held.incr.length !== latest.incr.length))) {
            throw new Error('waiting for complete base chain');
          }
          putLink(d, m, join(path, 'MANIFEST.json'), m.archive ? join(path, m.archive) : null);
          const heldAt = kind === 'full' ? held.full_at : held.tail_at;
          if (kind === 'incr' || !heldAt || m.createdAt >= heldAt) {
            // Retrying an older full still archives it, but cannot rewind the destination.
            if (kind !== 'full' || held.full !== m.id) held = next;
          }
          writeJson(heldFile(d.id), held);
          rmSync(path, { recursive: true, force: true });
          ledgerRow(kind, m.id, m.base_full ?? '-', m.bytes, 0, 'COPY-RETRY-OK', m.msg_last_id, d.id);
        } catch (e) {
          const id = m?.id ?? path.split('/').at(-1)!;
          const error = String(e).slice(0, 160);
          failure ??= { id, at: new Date().toISOString(), error };
          ledgerRow(kind, id, m?.base_full ?? '-', 0, 0, 'COPY-FAIL', null, `${d.id}: ${error}`);
        }
      }
      copyState(d.id, kind, failure);
      if (failure) alert(`hq-backup-copy-${d.id}-${kind}`, 'P1', `${kind} ${failure.id} copy to ${d.id}: ${failure.error}`, null, policy.rpo.realertMin);
    }
    if (!held.full || !KINDS.every((k) => d.kinds.includes(k))) continue;
    const lf = join(WORK, `copy-latest-${process.pid}.json`);
    const pointer = pointerFor(latest, held);
    // A tail cannot mask a missing incremental on the same full.
    if (held.full === latest.full && held.incr.length < latest.incr.length
      && Date.parse(pointer.tail_at ?? '') > Date.parse(held.incr_at ?? held.full_at ?? '')) {
      pointer.tail = null; pointer.tail_at = undefined; pointer.tail_checked_at = undefined;
    }
    try {
      writeJson(lf, pointer);
      destPut(d, lf, 'LATEST.json');
    } catch (e) {
      ledgerRow('status', held.full, held.full, 0, 0, 'COPY-FAIL', null, `${d.id} LATEST: ${String(e).slice(0, 120)}`);
    } finally { rmSync(lf, { force: true }); }
  }
}

/** Declared copies that failed (dest → kind → last failure) · cleared by the next good copy · status reports them until then. */
type CopyFails = Record<string, Record<string, { id: string; at: string; error: string }>>;
function copyState(dest: string, kind: LinkKind, failure: { id: string; at: string; error: string } | null) {
  const f = join(STATE, 'copy-fail.json'); const s = readJson<CopyFails>(f, {});
  if (failure) (s[dest] ??= {})[kind] = failure; else if (s[dest]?.[kind]) { delete s[dest][kind]; if (!Object.keys(s[dest]).length) delete s[dest]; } else return;
  writeJson(f, s);
}
const heldFile = (destId: string) => join(STATE, `held-${destId}.json`);
function readHeld(destId: string): Held { return readJson<Held>(heldFile(destId), { full: null, incr: [], tail: null }); }

export function copyViolations(s: CopyFails): Array<{ kind: string; ageMin: number | null; limitMin: number; severity: 'P0' | 'P1'; dest: string; id: string }> {
  return Object.entries(s).flatMap(([dest, k]) => Object.entries(k).map(([kind, v]) => ({ kind: `copy-${dest}-${kind}`, ageMin: null, limitMin: 0, severity: 'P1' as const, dest, id: v.id })));
}

/**
 * HQ-MOVE-BACKUP-CHAIN-NODE C2 — the chain lock names its owner ({pid · host · startedAt} in lock/owner.json) and a lock whose
 * owner is gone is reclaimed. 12-14 00:2x: the first tail after a 5-hour gap hit the trigger's 230 s limit, the killed run left
 * an empty lock directory, and every later run refused «another chain run holds … (29/59 min)» for 5 hours.
 * Reclaim when: the owner's pid is dead on this host · or no owner file and the directory is older than the grace (a live run
 * writes its owner right after mkdir) · or the owner is older than the hard cap (hung). A live owner inside the cap is never touched.
 */
export interface ChainLockOwner { readonly pid: number; readonly host: string; readonly startedAt: string }
export type ChainLockDecision = { readonly take: true; readonly reclaimed: string | null } | { readonly take: false; readonly reason: string };
export function chainLockDecision(input: { owner: ChainLockOwner | null; dirAgeMs: number; now: number; host: string; pidAlive: (pid: number) => boolean; graceMs?: number; capMs?: number }): ChainLockDecision {
  const grace = input.graceMs ?? 2 * 60_000; // 출처: scripts/hq-backup-chain.ts lock() — owner.json is written right after mkdir
  const cap = input.capMs ?? 3 * 3_600_000; // 출처: scripts/hq-backup-chain.ts lock() — the old age-only cap (3 h)
  const o = input.owner;
  if (!o) return input.dirAgeMs >= grace ? { take: true, reclaimed: `ownerless lock ${Math.round(input.dirAgeMs / 60_000)} min` } : { take: false, reason: `lock being created (${Math.round(input.dirAgeMs / 1000)} s, no owner yet)` };
  const age = input.now - Date.parse(o.startedAt);
  if (o.host === input.host && !input.pidAlive(o.pid)) return { take: true, reclaimed: `owner pid ${o.pid} dead (${Math.round(age / 60_000)} min)` };
  if (Number.isFinite(age) && age >= cap) return { take: true, reclaimed: `owner pid ${o.pid}@${o.host} past the ${Math.round(cap / 3_600_000)} h cap` };
  return { take: false, reason: `another chain run holds the lock (pid ${o.pid}@${o.host} · ${Math.round(age / 60_000)} min)` };
}
const pidAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

/** Another run holds the lock now. Any other failure (permission, full disk) is not this, and waiting does not help it. */
export class ChainLockBusy extends Error {}
const takeDir = (dir: string, busy: () => void): void => {
  try { mkdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; busy(); }
};
export function acquireChainLock(work: string, now = Date.now(), host = hostname(), alive: (pid: number) => boolean = pidAlive): { release: () => void; reclaimed: string | null } {
  const dir = join(work, 'lock'); mkdirSync(work, { recursive: true });
  const mine: ChainLockOwner = { pid: process.pid, host, startedAt: new Date(now).toISOString() };
  const readOwner = (d: string): ChainLockOwner | null => { try { return JSON.parse(readFileSync(join(d, 'owner.json'), 'utf8')) as ChainLockOwner; } catch { return null; } };
  const same = (o: ChainLockOwner | null) => !!o && o.pid === mine.pid && o.host === mine.host && o.startedAt === mine.startedAt;
  let reclaimed: string | null = null;
  takeDir(dir, () => {
    let age: number;
    try { age = now - statSync(dir).mtimeMs; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new ChainLockBusy(`the chain lock was released while it was read — ${dir}`); throw e; }
    const d = chainLockDecision({ owner: readOwner(dir), dirAgeMs: age, now, host, pidAlive: alive });
    if (!d.take) throw new ChainLockBusy(`${d.reason} — ${dir}`);
    // Atomic reclaim: rename the stale lock away (one reclaimer wins the rename) · then mkdir (one creator wins).
    const stale = `${dir}.stale-${process.pid}-${now}`;
    try { renameSync(dir, stale); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; throw new ChainLockBusy(`another run reclaimed the chain lock first — ${dir}`); }
    rmSync(stale, { recursive: true, force: true });
    takeDir(dir, () => { throw new ChainLockBusy(`another chain run took the lock after the reclaim — ${dir}`); });
    reclaimed = d.reclaimed;
  });
  writeFileSync(join(dir, 'owner.json'), JSON.stringify(mine));
  // Release only our own lock, atomically: rename it aside, then check the owner inside; a lock that is not ours goes back.
  const release = () => {
    const aside = `${dir}.release-${process.pid}-${now}`;
    try { renameSync(dir, aside); } catch { return; }            // already gone (reclaimed past the cap) — nothing of ours to remove
    if (same(readOwner(aside))) { rmSync(aside, { recursive: true, force: true }); return; }
    try { renameSync(aside, dir); } catch { /* a third run created a lock in this instant — leave the moved one as …release-* (never delete another owner's lock) */ }
  };
  return { release, reclaimed };
}

/** The lock, asking once more after `retryMin` when a live run holds it. 0 = at once or not at all (the next 30-minute link is near). */
export async function acquireChainLockOnceMore(work: string, retryMin: number, sleep: (ms: number) => Promise<unknown> = ms => new Promise(done => setTimeout(done, ms)), acquire = acquireChainLock) {
  try { return acquire(work); } catch (e) {
    if (!(e instanceof ChainLockBusy) || !(retryMin > 0)) throw e;
    console.error(`hq-backup-chain: ${String(e).slice(0, 160)} · once more in ${retryMin} min`);
    await sleep(retryMin * 60_000); // not-policy: minutes → ms
    return acquire(work);
  }
}

async function lock(retryMin: number): Promise<() => void> {
  const l = await acquireChainLockOnceMore(WORK, retryMin);
  if (l.reclaimed) console.error(`hq-backup-chain: reclaimed chain lock — ${l.reclaimed}`);
  return l.release;
}

function items(policy: ChainPolicy): SetItem[] {
  const board = existsSync(join(SRC, 'release/current-board.json')) ? readFileSync(join(SRC, 'release/current-board.json'), 'utf8') : null;
  return resolveSets(policy, readFileSync(graphFile(policy), 'utf8'), board);
}

/** Bring <root>/{elanous,seat-state,memory} up to the HQ. Returns changed/deleted paths relative to <root>. */
async function syncInto(policy: ChainPolicy, root: string, set: SetItem[], withText: boolean, hashState: string | null): Promise<{ changed: string[]; deleted: string[] }> {
  const changed: string[] = []; const deleted: string[] = [];
  try { return await syncSteps(policy, root, set, withText, hashState, changed, deleted); } catch (e) {
    // what already reached the stage must ride a later link — the caller folds this into pending.json before failing
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial: { changed: [...new Set(changed)].sort(), deleted: [...new Set(deleted)].sort() } });
  }
}
async function syncSteps(policy: ChainPolicy, root: string, set: SetItem[], withText: boolean, hashState: string | null, changed: string[], deleted: string[]): Promise<{ changed: string[]; deleted: string[] }> {
  const ex = policy.sets.excludeGlobs;
  const sourceExists = (src: string, path: string): boolean => {
    try { statSync(src); return true; }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw e;
    }
    const staged = join(root, path);
    if (existsSync(staged)) {
      rmSync(staged, { recursive: true });
      deleted.push(path);
    }
    return false;
  };
  const hashes = hashState ? readJson<Record<string, string>>(hashState, {}) : {};
  mkdirSync(join(root, 'elanous'), { recursive: true });
  const snap = join(WORK, `snap-${process.pid}`); mkdirSync(snap, { recursive: true });
  try {
    for (const it of set.filter((i) => i.kind === 'sqlite')) {
      const dst = join(root, 'elanous', it.path);
      if (!sourceExists(join(SRC, it.path), `elanous/${it.path}`)) { delete hashes[it.path]; continue; }
      const tmp = join(snap, it.path.replace(/\//g, '__'));
      bash(`nice -n 19 sqlite3 ${q(join(SRC, it.path))} ".timeout 30000" ".backup ${q(tmp)}" && sqlite3 ${q(tmp)} "pragma journal_mode=DELETE;" >/dev/null`);
      const h = await sha256File(tmp);
      if (h !== hashes[it.path] || !existsSync(dst)) { mkdirSync(dirname(dst), { recursive: true }); renameSync(tmp, dst); hashes[it.path] = h; changed.push(`elanous/${it.path}`); }
    }
  } finally { rmSync(snap, { recursive: true, force: true }); }
  if (hashState) writeJson(hashState, hashes);
  const rsync = (args: string[], cwd: string | undefined, prefix: string) => {
    const r = sh('rsync', ['-a', '--itemize-changes', '--out-format=%i %n', ...args], { cwd, allowFail: true });
    // 24 = a file vanished · 23 whose every error line is «No such file» = the same race on a live state dir (a journal that came
    // and went between the file list and the open) — the next link carries the file if it is still there.
    const vanishedOnly = r.code === 23 && r.err.split('\n').filter((l) => /error/i.test(l) && !/some files\/attrs were not transferred/i.test(l)).every((l) => /No such file or directory/.test(l));
    const p = parseItemize(r.out); changed.push(...p.changed.map((x) => prefix + x)); deleted.push(...p.deleted.map((x) => prefix + x));
    if (r.code !== 0 && r.code !== 24 && !vanishedOnly) throw new Error(`rsync ${prefix} rc=${r.code}: ${r.err.slice(0, 200)}`);
  };
  // rsync --delete leaves a path that became excluded in the stage, and every later full would carry it again.
  for (const g of ex.filter((x) => x.includes('/') && !x.includes('*'))) {
    const staged = join(root, 'elanous', g);
    if (existsSync(staged)) { rmSync(staged, { recursive: true }); deleted.push(`elanous/${g}`); }
  }
  const paths = set.filter((i) => i.kind === 'path' && sourceExists(join(SRC, i.path), `elanous/${i.path}`)).map((i) => i.path);
  if (paths.length) rsync(['--relative', '--delete', ...[...ex, '*.db', '*.sqlite'].flatMap((g) => ['--exclude', g]), ...paths, join(root, 'elanous') + '/'], SRC, 'elanous/');
  if (withText) {
    const seatRoot = join(HQROOT, policy.sets.seatState.root);
    if (sourceExists(seatRoot, 'seat-state')) {
      const pruneDirs = [...ex, ...policy.sets.seatStateExcludeGlobs].filter((g) => !g.includes('/') && (!g.includes('.') || g === '.git')).map((g) => `-name ${q(g)}`).join(' -o ');
      const list = bash(`cd ${q(seatRoot)} && find . \\( ${pruneDirs} \\) -prune -o -type f -mtime -${policy.sets.seatState.maxAgeDays} -size -50M -print 2>/dev/null | sed 's|^\\./||'`, true).out
        .split('\n').filter((p) => p && !excludedBy(p, [...ex, ...policy.sets.seatStateExcludeGlobs]));
      for (const k of policy.sets.seatState.keep) {
        const names = k.ext.map((e) => `-name '*.${e}'`).join(' -o ');
        list.push(...bash(`cd ${q(seatRoot)} && find ./${k.dir === '.' ? '' : k.dir} -maxdepth 1 -type f \\( ${names} \\) -size -${policy.sets.seatState.keepMaxMb * 1024}k -print 2>/dev/null | sed -E 's|^\\./+||'`, true).out
          .split('\n').filter((p) => p && !excludedBy(p, ex)));
      }
      const lf = join(WORK, `seat-list-${process.pid}`); writeFileSync(lf, [...new Set(list)].join('\n') + '\n');
      mkdirSync(join(root, 'seat-state'), { recursive: true });
      try { rsync([`--files-from=${lf}`, seatRoot + '/', join(root, 'seat-state') + '/'], undefined, 'seat-state/'); } finally { rmSync(lf, { force: true }); }
    }
    const hqPaths = policy.sets.hqRootPaths.filter((p) => sourceExists(join(HQROOT, p), `hq/${p}`));
    if (hqPaths.length) { mkdirSync(join(root, 'hq'), { recursive: true }); rsync(['--relative', '--delete', ...ex.flatMap((g) => ['--exclude', g]), ...hqPaths, join(root, 'hq') + '/'], HQROOT, 'hq/'); }
    for (const m of policy.sets.memoryDirs) {
      const name = m.split('/').slice(-2).join('__');
      if (!sourceExists(join(HOME, m), `memory/${name}`)) continue;
      mkdirSync(join(root, 'memory', name), { recursive: true });
      rsync(['--delete', ...ex.flatMap((g) => ['--exclude', g]), join(HOME, m) + '/', join(root, 'memory', name) + '/'], undefined, `memory/${name}/`);
    }
  }
  if (withText && policy.sets.hostFacts) {
    for (const [name, text] of hostFacts()) {
      const f = join(root, 'host', name);
      if (existsSync(f) && readFileSync(f, 'utf8') === text) continue;
      mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); changed.push(`host/${name}`);
    }
  }
  return { changed: [...new Set(changed)].sort(), deleted: [...new Set(deleted)].sort() };
}

/** A source that cannot be read is left out, never written as empty: the stage keeps the last good copy. */
function hostFacts(): [string, string][] {
  const out: [string, string][] = [];
  const add = (name: string, line: string) => { const r = bash(`${line} 2>/dev/null`, true); if (r.code === 0 && r.out.trim()) out.push([name, r.out]); };
  add('crontab.txt', 'crontab -l');
  add('repo-local-branches.txt', `git --git-dir ${q(join(HQROOT, 'repo.git'))} for-each-ref --format='%(refname) %(objectname)' refs/heads`);
  add('repo-stash-list.txt', `git --git-dir ${q(join(HQROOT, 'repo.git'))} stash list`);
  add('eln-version.txt', 'eln --version');
  add('tailscale-serve.json', 'tailscale serve status --json');
  const config = join(SRC, 'config.json');
  if (existsSync(config)) out.push(['config.redacted.json', JSON.stringify(redactConfig(JSON.parse(readFileSync(config, 'utf8'))), null, 1) + '\n']);
  const agents = join(HOME, 'Library/LaunchAgents');
  for (const f of existsSync(agents) ? readdirSync(agents).filter((n) => n.includes('elanous') && n.endsWith('.plist')) : []) {
    const text = readFileSync(join(agents, f), 'utf8');
    out.push(/token|api_key|secret|password/i.test(text) ? [`LaunchAgents/${f}.skipped`, 'holds inline values, not copied\n'] : [`LaunchAgents/${f}`, text]);
  }
  return out;
}

function leaseInfo(): { holder: string | null; gen: number | null } {
  const l = readJson<{ holder?: string; generation?: number }>(join(SRC, 'hq/local.json'), {});
  return { holder: l.holder ?? null, gen: typeof l.generation === 'number' ? l.generation : null };
}

// Box names do not match *.key or *.age, and live outside the rsynced state tree.
const boxPath = (p: string) => `boxed/${Buffer.from(p).toString('hex')}.box`;
function syncBoxes(policy: ChainPolicy, changed: string[], deleted: string[]): string[] {
  const missing: string[] = [];
  const hashesFile = join(STATE, 'boxed-hashes.json');
  const hashes = readJson<Record<string, string>>(hashesFile, {});
  const recipient = join(SRC, policy.encryption.recipientFile);
  for (const p of policy.sets.boxedFiles) {
    const relBox = boxPath(p), dst = join(STAGE, relBox);
    try {
      const data = readFileSync(join(SRC, p));
      const hash = createHash('sha256').update(data).update(readFileSync(recipient)).digest('hex');
      if (hash === hashes[p] && existsSync(dst)) continue;
      const result = spawnSync('age', ['-R', recipient], { input: data, maxBuffer: 16 * 1024 * 1024 });
      if (result.status !== 0 || !result.stdout?.length) throw new Error('boxing failed');
      mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
      writeFileSync(dst + '.tmp', result.stdout, { mode: 0o600 });
      renameSync(dst + '.tmp', dst);
      hashes[p] = hash;
      changed.push(relBox);
    } catch {
      missing.push(p);
      delete hashes[p];
      rmSync(dst + '.tmp', { force: true });
      if (existsSync(dst)) { rmSync(dst, { force: true }); deleted.push(relBox); }
    }
  }
  writeJson(hashesFile, hashes);
  return missing;
}

async function writeLink(asked: LinkKind) {
  const policy = loadPolicy(); const rec = recordDest(policy); const unlock = await lock(asked === 'tail' ? 0 : policy.lockRetryMin); const t0 = Date.now();
  const latestFile = join(STATE, 'latest.json');
  const latest = readJson<Latest>(latestFile, { full: null, incr: [], tail: null, updated_kst: '' });
  const kind: LinkKind = asked === 'tail' ? 'tail' : nextLinkKind(asked, latest, policy.chain.maxIncrementals);
  const minute = kstId(t0);
  const lastId = readJson<string>(join(STATE, 'last-id.json'), '');
  const ids = [latest.full, latest.tail, ...latest.incr, lastId].filter((v): v is string => !!v);
  let id = minute;
  if (ids.some((v) => v.startsWith(minute))) {
    id = minute + new Date(t0).toISOString().slice(17, 19);
    if (ids.some((v) => v.startsWith(id))) id += new Date(t0).toISOString().slice(20, 23);
  }
  let msgLast: number | null = null; let baseFull = '-';
  const tailDir = join(WORK, `tail-${process.pid}`);
  const arch = join(WORK, `${kind}-${id}.tar.zst.age`);
  const mf = join(WORK, `manifest-${process.pid}.json`);
  try {
    writeJson(join(STATE, 'last-id.json'), id);
    const all = items(policy);
    let root = STAGE; let list: string[]; let deleted: string[] = []; let set = all;
    let missingBoxes: string[] = [];
    if (kind === 'tail') {
      set = all.filter((i) => i.tier === 't1'); root = tailDir; rmSync(tailDir, { recursive: true, force: true });
      if (latest.tail_at && t0 - Date.parse(latest.tail_at) < policy.chain.tailMinIntervalMin * 60000) { ledgerRow('tail', '-', latest.full ?? '-', 0, 0, 'SKIP-INTERVAL', null, `last ${latest.tail}`); console.log('tail SKIP (interval)'); retryCopies(policy, rec, latest); return; }
      await syncInto(policy, tailDir, set, false, null);
      const fp = bash(`cd ${q(tailDir)} && find elanous -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -c1-16`).out.trim();
      if (fp === readJson<{ fp?: string }>(join(STATE, 'tail.json'), {}).fp) {
        latest.tail_checked_at = new Date(t0).toISOString(); latest.updated_kst = kstText(t0);
        const lf = join(WORK, `latest-${process.pid}.json`); writeJson(lf, latest);
        try { destPut(rec, lf, 'LATEST.json'); } finally { rmSync(lf, { force: true }); }
        writeJson(latestFile, latest);
        ledgerRow('tail', '-', latest.full ?? '-', 0, Math.round((Date.now() - t0) / 1000), 'SAME', null, `fp=${fp}`); console.log('tail SAME (tier-1 unchanged · checked)'); retryCopies(policy, rec, latest); return;
      }
      writeJson(join(STATE, 'tail.next.json'), { fp });
      list = walk(tailDir);
    } else {
      const pendingFile = join(STATE, 'pending.json');
      if (kind === 'full') {
        // seat-state lines that left the 14-day window leave the stage at the chain reset (never mid-chain).
        if (existsSync(join(STAGE, 'seat-state'))) bash(`find ${q(join(STAGE, 'seat-state'))} -type f -mtime +${policy.sets.seatState.maxAgeDays} -delete`, true);
      }
      let d: { changed: string[]; deleted: string[] };
      try { d = await syncInto(policy, STAGE, all, true, join(STATE, 'sqlite-hashes.json')); } catch (e) {
        const part = (e as { partial?: { changed: string[]; deleted: string[] } }).partial;
        if (part) writeJson(pendingFile, mergePending(readJson(pendingFile, { changed: [], deleted: [] }), part.changed, part.deleted));
        throw e;
      }
      missingBoxes = syncBoxes(policy, d.changed, d.deleted);
      const pending = mergePending(readJson(pendingFile, { changed: [], deleted: [] }), d.changed, d.deleted);
      writeJson(pendingFile, pending); // survives a failed upload — the next link carries it
      list = kind === 'full' ? walk(STAGE) : pending.changed.filter((p) => existsSync(join(STAGE, p)));
      deleted = pending.deleted;
    }
    const nowMs = Date.now();
    const ledgers = stampItems(join(root, 'elanous'), set, policy, nowMs);
    if (kind !== 'tail') for (const p of policy.sets.hqRootPaths) {
      const st = pathStamp(join(root, 'hq'), p, policy.manifest.jsonlTimeKeys, nowMs, policy.sets.excludeGlobs);
      ledgers.push({ path: `hq/${p}`, tier: 't2', kind: 'path', present: existsSync(join(root, 'hq', p)), lastRecordAt: st.lastRecordAt, rows: null, files: st.files });
    }
    const sqlite = set.filter((i) => i.kind === 'sqlite' && existsSync(join(root, 'elanous', i.path))).map((i) => ({
      path: i.path, rows_hint: ledgers.find((l) => l.path === i.path)?.rows ?? null,
      quick_check: sh('sqlite3', ['-readonly', join(root, 'elanous', i.path), 'pragma quick_check'], { allowFail: true }).out.trim().split('\n')[0] || 'error',
    }));
    const bad = sqlite.filter((s) => s.quick_check !== 'ok');
    if (bad.length) throw new Error(`quick_check failed: ${bad.map((b) => b.path).join(',')}`);
    msgLast = scalar(join(root, 'elanous/msg/messages.db'), 'select max(id) from msg_messages');
    const featuresRows = scalar(join(root, 'elanous/release/features.sqlite'), 'select count(*) from features');
    const pub = readFileSync(join(SRC, policy.encryption.recipientFile), 'utf8').trim();
    if (!/^age1[0-9a-z]+$/.test(pub)) throw new Error('age recipient missing or malformed');
    const archiveName = kind === 'tail' ? 't1.tar.zst.age' : 'bundle.tar.zst.age';
    let bytes = 0; let sha: string | null = null;
    list = list.filter((p) => !p.split('/').some((seg) => seg.startsWith('._')));
    if (list.length) {
      const lf = join(WORK, `list-${process.pid}`); writeFileSync(lf, list.join('\n') + '\n');
      try { bash(`cd ${q(root)} && COPYFILE_DISABLE=1 nice -n 19 tar --exclude '._*' -c -f - -T ${q(lf)} | nice -n 19 zstd -q -T4 -3 | age -r ${q(pub)} -o ${q(arch)}`); } finally { rmSync(lf, { force: true }); }
      bytes = statSync(arch).size; sha = await sha256File(arch);
    }
    const lease = leaseInfo();
    baseFull = kind === 'full' ? id : (latest.full ?? '-');
    const seq = kind === 'full' ? 0 : kind === 'incr' ? latest.incr.length + 1 : 0;
    const prev = kind === 'incr' ? (latest.incr[latest.incr.length - 1] ?? latest.full) : kind === 'tail' ? latest.tail : latest.full;
    const manifest: Manifest = {
      schema: 'hq-backup-chain-manifest@1', kind, id, seq, base_full: kind === 'tail' ? latest.full : baseFull, prev,
      createdAt: new Date(nowMs).toISOString(), created_kst: kstText(nowMs), host: hostname().split('.')[0], hq_holder: lease.holder, lease_gen: lease.gen,
      files: list.length, changed: kind === 'incr' ? list : [], deleted, sqlite, msg_last_id: msgLast, features_rows: featuresRows, ledgers,
      archive: list.length ? archiveName : null, bytes, sha256: sha,
      ...(kind !== 'tail' ? { missing_boxed_files: missingBoxes } : {}),
      ...(kind === 'tail' ? { t1_roots: set.map((i) => `elanous/${i.path}`), t1_files: list } : {}),
    };
    writeJson(mf, manifest);
    putLink(rec, manifest, mf, list.length ? arch : null);
    // The link is on the record destination — move the pointer, then clear what it carried.
    if (kind === 'full') { latest.full = id; latest.incr = []; latest.incr_at = undefined; latest.full_at = manifest.createdAt; }
    if (kind === 'incr') { latest.incr.push(id); latest.incr_at = manifest.createdAt; }
    if (kind === 'tail') { latest.tail = id; latest.tail_at = manifest.createdAt; latest.tail_checked_at = undefined; }
    latest.updated_kst = kstText(Date.now());
    const lf = join(WORK, `latest-${process.pid}.json`);
    writeJson(lf, latest);
    try { destPut(rec, lf, 'LATEST.json'); } finally { rmSync(lf, { force: true }); }
    // the tail fingerprint is committed only once the record pointer names this tail — a failed upload re-sends the same content
    if (kind === 'tail') renameSync(join(STATE, 'tail.next.json'), join(STATE, 'tail.json'));
    writeJson(latestFile, latest);
    if (kind !== 'tail') writeJson(join(STATE, 'pending.json'), { changed: [], deleted: [] });
    for (const d of policy.destinations.filter((x) => x.enabled && x !== rec && x.kinds.includes(kind))) {
      queueCopy(d, manifest, mf, arch);
    }
    retryCopies(policy, rec, latest);
    if (kind === 'full') for (const f of ['scripts/hq-backup-chain.ts', 'graphs/policies/hq-backup-chain.yaml', policy.sets.graph]) {
      // the restore tool travels with the data — a cloud HQ restores with what the bucket holds, before any landing.
      const src = f === 'graphs/policies/hq-backup-chain.yaml' ? POLICY_FILE : f === policy.sets.graph ? graphFile(policy) : join(REPO, f);
      for (const d of policy.destinations.filter((x) => x.enabled && KINDS.every((k) => x.kinds.includes(k)))) { try { destPut(d, src, `tools/${f}`); } catch { /* best effort */ } }
    }
    const sec = Math.round((Date.now() - t0) / 1000);
    const t1Newest = ledgers.filter((l) => l.tier === 't1' && l.lastRecordAt).map((l) => l.lastRecordAt!).sort().pop() ?? '-';
    ledgerRow(kind, id, baseFull, bytes, sec, 'OK', msgLast, `files=${list.length} deleted=${deleted.length} seq=${seq} t1_last_record=${t1Newest} dest=${policy.destinations.filter((x) => x.enabled && x.kinds.includes(kind)).map((x) => x.id).join('+')}`);
    console.log(`${kind} OK · ${id} · ${sec}s · ${Math.round(bytes / 1048576)}MB · files ${list.length} · deleted ${deleted.length} · msg_last_id ${msgLast ?? '-'}`);
  } catch (e) {
    const sec = Math.round((Date.now() - t0) / 1000);
    ledgerRow(kind, id, baseFull, 0, sec, 'FAIL', msgLast, String(e).slice(0, 300));
    const how = alert(`hq-backup-${kind}-fail`, 'P1', `${kind} link failed: ${String(e).slice(0, 200)}`, null, policy.rpo.realertMin);
    console.error(`${kind} FAIL · ${String(e).slice(0, 300)} · alert=${how}`);
    process.exitCode = 1;
  } finally {
    try {
      rmSync(tailDir, { recursive: true, force: true });
      rmSync(arch, { force: true });
      rmSync(mf, { force: true });
    } finally { unlock(); }
  }
}

async function status(json: boolean, doAlert: boolean, remote: boolean) {
  const policy = loadPolicy();
  let latest = readJson<Latest | null>(join(STATE, 'latest.json'), null);
  if (remote) { const f = join(WORK, `latest-r-${process.pid}.json`); try { destGet(recordDest(policy), 'LATEST.json', f); latest = readJson<Latest | null>(f, null); } finally { rmSync(f, { force: true }); } }
  const ages = backupAges(latest, Date.now());
  const mlf = join(HQROOT, policy.mirror.ledger);
  const measure = () => existsSync(mlf) ? mirrorAgeMin(String(spawnSync('tail', ['-n', '400', mlf], { encoding: 'utf8' }).stdout ?? ''), Date.now()) : null;
  const recovery = recoveryPolicy(parseYaml(readFileSync(POLICY_FILE, 'utf8')));
  const mirrorRecovery = doAlert && process.env.HQ_CHAIN_NO_ALERT !== '1' ? await recoverMirror(join(STATE, 'mirror-recovery'), policy.rpo.mirrorMin,
    recovery, {
      now: Date.now, age: measure, hosts: () => resourceFacts({ ledgerPath: resourceLedgerPath(SRC), fresh: true }).hosts,
      // The warm mirror lives on the warm standby. The failover order puts the cloud HQ first, which does not exist until a failover.
      target: () => standbyOf(readHqDeclaration(SRC), ['warm']) ?? loadGuardianBackupPlan({ srcDir: SRC, repoRoot: REPO }).peer,
      send: args => sh('eln', ['--config-dir', SRC, ...args], { allowFail: true, timeoutMs: recovery.notifyMs }),
      copy: (host, timeoutMs) => boundedCopy(join(REPO, 'scripts/hq-survival-backup.sh'), { ...process.env,
        HQ_BACKUP_SRC: SRC, HQ_BACKUP_HQ: HQROOT, HQ_BACKUP_PEER: host, HQ_BACKUP_LEDGER: mlf, HQ_FORCE_APPLY_MIRROR: '1' }, timeoutMs),
    }) : 'not-run';
  const mirrorAge = measure();
  const mv = mirrorViolation(mirrorAge, policy.rpo);
  const vio: Array<{ kind: string; ageMin: number | null; limitMin: number; severity: 'P0' | 'P1' }> = [...rpoViolations(ages, policy.rpo), ...(mv ? [mv] : []), ...copyViolations(readJson<CopyFails>(join(STATE, 'copy-fail.json'), {}))];
  const rec = recoverable(ages, mirrorAge);
  const now = `newest recoverable copy ${rec.criticalMin ?? '∞'}m (${rec.criticalFrom}) · whole state ${rec.wholeMin ?? '∞'}m`;
  // One alarm for age, whatever kind is late: the reader needs «how old is what I can restore», not one row per kind.
  const late = vio.filter((v) => v.kind !== 'mirror' && !v.kind.startsWith('copy-'));
  const alerts = !doAlert ? [] : [
    ...(late.length ? [alert('hq-backup-recoverable', late.some((v) => v.severity === 'P0') ? 'P0' : 'P1',
      `${now} · late: ${late.map((v) => `${v.kind} ${v.ageMin ?? '∞'}m > ${v.limitMin}m`).join(', ')}`, `recoverable_age_min=${rec.criticalMin ?? 99999}/${policy.rpo.tailMin} min`, policy.rpo.realertMin)] : []),
    ...vio.filter((v) => v.kind.startsWith('copy-')).map((v) => alert(`hq-backup-rpo-${v.kind}`, v.severity, `declared copy missing: ${v.kind}`, `backup_age_min=${v.ageMin ?? 99999}/${v.limitMin} min`, policy.rpo.realertMin))];
  if (doAlert) alerts.push(`mirror-recovery:${mirrorRecovery}`);
  const line = `${now} · mirror ${mirrorAge ?? '∞'}m(≤${policy.rpo.mirrorMin}) · tail ${ages.tail ?? '∞'}m(≤${policy.rpo.tailMin}) · incr ${ages.incr ?? '∞'}m(≤${policy.rpo.incrMin}) · full ${ages.full ?? '∞'}m(≤${policy.rpo.fullMin})`;
  if (doAlert || vio.length) ledgerRow('status', '-', latest?.full ?? '-', 0, 0, vio.length ? 'RPO-VIOLATION' : 'OK', null, `${line} ${vio.map((v) => `${v.kind}:${v.severity}`).join(',')} ${alerts.join(',')}`);
  if (json) console.log(JSON.stringify({ latest, recoverable: rec, ages: { ...ages, mirror: mirrorAge }, rpo: policy.rpo, violations: vio, alerts }, null, 2));
  else console.log(`hq-backup-chain · ${line} · ${vio.length ? `RPO VIOLATION ${vio.map((v) => `${v.kind}:${v.severity}`).join(',')}` : 'RPO ok'} · full=${latest?.full ?? '-'} incr=${latest?.incr.length ?? 0} tail=${latest?.tail ?? '-'}`);
  if (vio.length) process.exitCode = 2;
}

/** The age identity as a 0600 temp file: --identity-file, else the state root's secrets file (no value ever printed). */
function identityFile(policy: ChainPolicy, given: string | undefined, target: string): { file: string; cleanup: () => void } {
  if (given) { if (!existsSync(given)) throw new Error(`identity file not found: ${given}`); return { file: given, cleanup: () => {} }; }
  for (const root of [SRC, target]) {
    const s = readJson<{ secrets?: Record<string, unknown> }>(join(root, 'secrets.json'), {}).secrets ?? {};
    for (const id of policy.encryption.identityVaultIds) {
      const v = s[id];
      if (typeof v === 'string' && v.includes('AGE-SECRET-KEY-')) {
        const f = join(STATE, `identity-${process.pid}`); mkdirSync(STATE, { recursive: true });
        writeFileSync(f, v.endsWith('\n') ? v : v + '\n', { mode: 0o600 });
        return { file: f, cleanup: () => rmSync(f, { force: true }) };
      }
    }
  }
  throw new Error(`no age identity (vault ${policy.encryption.identityVaultIds.join(' · ')}) — restore credentials first or pass --identity-file`);
}

function fetchManifest(d: ChainDestination, kind: LinkKind, id: string): Manifest {
  const f = join(WORK, 'dl', kind, id, 'MANIFEST.json'); destGet(d, `${kind}/${id}/MANIFEST.json`, f); return readJson<Manifest>(f, null as unknown as Manifest);
}

async function restore(a: Map<string, string>, flags: Set<string>) {
  const policy = loadPolicy(); const t0 = Date.now();
  const target = resolve(a.get('--target') ?? fail('restore: --target <stateDir> required'));
  const dry = flags.has('--dry-run'); const maxAgeH = Number(a.get('--max-age-h') ?? 48);
  if (!Number.isFinite(maxAgeH) || maxAgeH < 0) throw new Error('restore: --max-age-h must be a non-negative number');
  // The first chain-holding destination whose LATEST.json this identity can read (org policy may keep a VM out of one · G2).
  let rec: ChainDestination | null = null; let latest: Latest | null = null; const tried: string[] = [];
  for (const d of policy.destinations.filter((x) => x.enabled && KINDS.every((k) => x.kinds.includes(k)))) {
    const lf = join(WORK, `latest-x-${process.pid}.json`);
    try { destGet(d, 'LATEST.json', lf); latest = readJson<Latest | null>(lf, null); if (latest?.full) { rec = d; break; } tried.push(`${d.id}:no-full`); }
    catch (e) { tried.push(`${d.id}:${String(e).includes('403') || /denied|forbidden|permission/i.test(String(e)) ? 'denied' : 'unreadable'}`); }
    finally { rmSync(lf, { force: true }); }
  }
  if (!rec || !latest) { console.log(JSON.stringify({ restored: false, gaps: tried.map((t) => `destination:${t}`) })); process.exitCode = 1; return; }
  const fullId = (a.get('--full') ?? 'latest') === 'latest' ? latest.full : a.get('--full')!;
  if (!fullId) throw new Error('restore: no full link on the record destination');
  const full = fetchManifest(rec, 'full', fullId);
  const incrIds = fullId === latest.full ? latest.incr : destList(rec, 'incr');
  const expected = fullId === latest.full ? latest.incr : undefined;
  const incs = incrIds.map((id) => { try { return fetchManifest(rec!, 'incr', id); } catch { return null; } }).filter((m): m is Manifest => !!m && m.base_full === fullId);
  const tailOpt = a.get('--tail') ?? 'latest';
  const linkGaps: string[] = [];
  // a link the pointer names but the bucket lacks is a gap, not an abort — restore runs to the last whole point (장면 ② 1회차)
  const tails = (tailOpt === 'none' ? [] : [tailOpt === 'latest' ? latest.tail : tailOpt].filter((x): x is string => !!x))
    .map((id) => { try { return fetchManifest(rec!, 'tail', id); } catch { linkGaps.push(`missing-link:tail/${id}`); return null; } }).filter((m): m is Manifest => !!m);
  const incrOpt = a.get('--incr') ?? 'all';
  const plan = planRestore(full, incs, tails, { incr: incrOpt === 'all' || incrOpt === 'none' ? incrOpt : incrOpt.split(','), tail: tailOpt !== 'none', expected });
  let head = plan.tail ?? plan.incr[plan.incr.length - 1] ?? plan.full;
  const rpoAgeSec = Math.round((Date.now() - Date.parse(head.createdAt)) / 1000);
  const receipt: Record<string, unknown> = { restored: false, source: rec.id, full: full.id, incr_applied: plan.incr.map((m) => m.id), tail: plan.tail?.id ?? null, rpo_age_sec: rpoAgeSec, msg_last_id: null, features_rows: null, quick_check: '0/0', fed_lint: null, gaps: [...linkGaps, ...plan.gaps], restore_sec: 0 };
  const rejectStale = () => {
    const ageMs = Date.now() - Date.parse(head.createdAt);
    if (Number.isFinite(ageMs) && ageMs <= maxAgeH * 3600000) return false;
    (receipt.gaps as string[]).push(Number.isFinite(ageMs)
      ? `too-old:${Math.round(ageMs / 3600000)}h>${maxAgeH}h` : `invalid-created-at:${head.id}`);
    Object.assign(receipt, { target_untouched: true, restore_sec: Math.round((Date.now() - t0) / 1000) });
    console.log(JSON.stringify(receipt)); process.exitCode = 1; return true;
  };
  if (rejectStale()) return;
  if (dry) { receipt.dry_run = true; receipt.catch_up_from = catchUpFrom(plan); console.log(JSON.stringify(receipt)); return; }
  const ident = identityFile(policy, a.get('--identity-file') ?? process.env.HQ_CHAIN_IDENTITY_FILE, target);
  const inc = `${target}.incoming-${process.pid}`; rmSync(inc, { recursive: true, force: true }); mkdirSync(inc, { recursive: true });
  const timings: Array<{ id: string; sec: number; bytes: number }> = [];
  const unboxed = new Map<string, Buffer>();
  try {
    for (const [kind, m] of [['full', plan.full] as const, ...plan.incr.map((m) => ['incr', m] as const), ...(plan.tail ? [['tail', plan.tail] as const] : [])]) {
      const s = Date.now();
      if (m.archive) {
        const f = join(WORK, 'dl', kind, m.id, m.archive);
        try {
          destGet(rec, `${kind}/${m.id}/${m.archive}`, f);
          if (m.sha256 && (await sha256File(f)) !== m.sha256) throw new Error('sha256 mismatch');
        } catch (e) {
          if (kind === 'full') throw new Error(`full archive unusable: ${m.id}: ${String(e).slice(0, 160)}`);
          // stop at the last whole point: this link and every later one stay out, named in gaps
          rmSync(f, { force: true });
          const applied = timings.map((t) => t.id);
          (receipt.gaps as string[]).push(`missing-archive:${kind}/${m.id}`);
          if (kind === 'incr') {
            (receipt.gaps as string[]).push(...plan.incr.slice(plan.incr.indexOf(m) + 1).map((x) => `after-gap:incr/${x.id}`));
          }
          receipt.incr_applied = plan.incr.map((x) => x.id).filter((x) => applied.includes(x));
          if (plan.tail && !applied.includes(plan.tail.id)) { if (kind !== 'tail') (receipt.gaps as string[]).push(`after-gap:tail/${plan.tail.id}`); receipt.tail = null; plan.tail = null; }
          plan.incr = plan.incr.filter((x) => applied.includes(x.id));
          const at = plan.tail ?? plan.incr[plan.incr.length - 1] ?? plan.full;
          receipt.rpo_age_sec = Math.round((Date.now() - Date.parse(at.createdAt)) / 1000); head = at;
          break;
        }
      }
      for (const p of m.deleted) {
        if (!/^(?:(?:elanous|hq|memory|boxed)\/.+|seat-state(?:\/.*)?)$/.test(p) || p.split('/').some((seg) => seg === '.' || seg === '..' || !seg)) {
          throw new Error(`invalid manifest deletion: ${p}`);
        }
        rmSync(join(inc, p), { recursive: true, force: true });
      }
      if (m.archive) {
        const f = join(WORK, 'dl', kind, m.id, m.archive);
        // bsdtar can exit after the logical EOF while zstd is still writing tar padding.
        try {
          bash(`age -d -i ${q(ident.file)} ${q(f)} | zstd -d -q | (tar --exclude '._*' -x -f - -C ${q(inc)} && cat >/dev/null)`);
        } finally { rmSync(f, { force: true }); }
      }
      if (kind === 'tail' && m.t1_roots && m.t1_files) {
        for (const p of tailPrune(walk(inc), m.t1_roots, m.t1_files)) rmSync(join(inc, p), { force: true });
      }
      timings.push({ id: m.id, sec: Math.round((Date.now() - s) / 1000), bytes: m.bytes });
    }
    for (const p of policy.sets.boxedFiles) {
      const box = join(inc, boxPath(p));
      if (!existsSync(box)) continue;
      const r = spawnSync('age', ['-d', '-i', ident.file, box], { maxBuffer: 16 * 1024 * 1024 });
      if (r.status !== 0 || !r.stdout) throw new Error(`restore: cannot open boxed file ${p}`);
      unboxed.set(p, r.stdout);
    }
  } catch (e) {
    rmSync(inc, { recursive: true, force: true });
    throw e;
  } finally { ident.cleanup(); }
  if (rejectStale()) { rmSync(inc, { recursive: true, force: true }); return; }
  const dbs = walk(join(inc, 'elanous')).filter((p) => (p.endsWith('.db') || p.endsWith('.sqlite')) && !p.split('/').some((seg) => seg.startsWith('._')));
  const ok = dbs.filter((p) => sh('sqlite3', ['-readonly', join(inc, 'elanous', p), 'pragma quick_check'], { allowFail: true }).out.trim().split('\n')[0] === 'ok').length;
  if (ok !== dbs.length || dbs.length === 0) {
    // verify before apply: a damaged restore never touches the target
    rmSync(inc, { recursive: true, force: true });
    Object.assign(receipt, { quick_check: `${ok}/${dbs.length}`, target_untouched: true, restore_sec: Math.round((Date.now() - t0) / 1000) });
    ledgerRow('restore', head.id, full.id, timings.reduce((s, t) => s + t.bytes, 0), receipt.restore_sec as number, 'FAIL', null, `quick_check ${ok}/${dbs.length} · target untouched ${target}`);
    console.log(JSON.stringify(receipt)); process.exitCode = 1; return;
  }
  mkdirSync(target, { recursive: true });
  sh('rsync', ['-a', join(inc, 'elanous') + '/', target + '/']); // overlay: the target's own config stays
  const applied = [plan.full, ...plan.incr, ...(plan.tail ? [plan.tail] : [])];
  const ledgers = new Map(applied.flatMap((m) => m.ledgers.map((l) => [l.path, l] as const)));
  const empty = join(inc, '.empty'); mkdirSync(empty);
  // Mirror backed-up roots, including absent roots. Exclusions still protect target-local data.
  const mirrorRoot = (src: string, dst: string, excludes: string[]) => {
    if (!existsSync(dst)) return;
    if (lstatSync(dst).isDirectory()) {
      if (existsSync(src) && !lstatSync(src).isDirectory()) return;
      sh('rsync', ['-a', '--delete', ...excludes.flatMap((g) => ['--exclude', g]), (existsSync(src) ? src : empty) + '/', dst + '/']);
      if (!existsSync(src) && !readdirSync(dst).length) rmdirSync(dst);
    } else if (!existsSync(src)) rmSync(dst);
  };
  const stateExcludes = [...policy.sets.excludeGlobs, '*.db', '*.sqlite'];
  for (const [p, l] of ledgers) {
    if (p.startsWith('hq/') && policy.sets.hqRootPaths.includes(p.slice(3))) continue;
    if (excludedBy(p, policy.sets.excludeGlobs)) continue;
    const src = join(inc, 'elanous', p); const dst = join(target, p);
    if (l.kind === 'path') mirrorRoot(src, dst, stateExcludes);
    else if (!l.present && !existsSync(src)) rmSync(dst, { force: true });
  }
  const seatTo = a.get('--seat-state-to') ?? join(target, '.restored', 'seat-state');
  if (existsSync(join(inc, 'seat-state'))) { mkdirSync(seatTo, { recursive: true }); sh('rsync', ['-a', join(inc, 'seat-state') + '/', seatTo + '/']); }
  const hqTo = a.get('--hq-root-to') ?? join(target, '.restored', 'hq');
  if (existsSync(join(inc, 'hq'))) { mkdirSync(hqTo, { recursive: true }); sh('rsync', ['-a', join(inc, 'hq') + '/', hqTo + '/']); }
  if (existsSync(join(inc, 'memory'))) { mkdirSync(join(target, '.restored'), { recursive: true }); sh('rsync', ['-a', join(inc, 'memory') + '/', join(target, '.restored', 'memory') + '/']); }
  if (existsSync(join(inc, 'host'))) { mkdirSync(join(target, '.restored'), { recursive: true }); sh('rsync', ['-a', join(inc, 'host') + '/', join(target, '.restored', 'host') + '/']); }
  for (const p of policy.sets.hqRootPaths) {
    if (ledgers.get(`hq/${p}`)?.present === false && !excludedBy(p, policy.sets.excludeGlobs)) {
      mirrorRoot(join(inc, 'hq', p), join(hqTo, p), policy.sets.excludeGlobs);
    }
  }
  for (const m of applied) for (const p of m.deleted) {
    if (existsSync(join(inc, p))) continue;
    if (p.startsWith('elanous/')) {
      const relPath = p.slice(8);
      if (!excludedBy(relPath, stateExcludes)) mirrorRoot(join(inc, p), join(target, relPath), stateExcludes);
    } else if (p.startsWith('hq/')) {
      if (!excludedBy(p.slice(3), policy.sets.excludeGlobs)) mirrorRoot(join(inc, p), join(hqTo, p.slice(3)), policy.sets.excludeGlobs);
    } else if (p === 'seat-state' || p.startsWith('seat-state/')) {
      const excludes = [...policy.sets.excludeGlobs, ...policy.sets.seatStateExcludeGlobs];
      if (!excludedBy(p, excludes)) mirrorRoot(join(inc, p), join(seatTo, p.slice('seat-state'.length)), excludes);
    } else if (!p.startsWith('boxed/') && !excludedBy(p, policy.sets.excludeGlobs)) {
      mirrorRoot(join(inc, p), join(target, '.restored', p), policy.sets.excludeGlobs);
    }
  }
  for (const [p, data] of unboxed) {
    const dst = join(target, p);
    mkdirSync(dirname(dst), { recursive: true, mode: 0o700 });
    // Replace any existing file to enforce mode even when it was previously broader.
    rmSync(dst, { force: true });
    writeFileSync(dst, data, { mode: 0o600, flag: 'wx' });
  }
  rmSync(inc, { recursive: true, force: true });
  const lint = existsSync(join(target, 'federation.yaml')) ? sh('eln', ['federation', 'lint', '--file', join(target, 'federation.yaml')], { allowFail: true }) : null;
  Object.assign(receipt, {
    restored: ok === dbs.length && dbs.length > 0, msg_last_id: scalar(join(target, 'msg/messages.db'), 'select max(id) from msg_messages'),
    features_rows: scalar(join(target, 'release/features.sqlite'), 'select count(*) from features'), quick_check: `${ok}/${dbs.length}`,
    fed_lint: lint ? (lint.code === 0 ? 0 : (/(\d+)\s+error/.exec(lint.out + lint.err)?.[1] ? Number(/(\d+)\s+error/.exec(lint.out + lint.err)![1]) : lint.code)) : null,
    restore_sec: Math.round((Date.now() - t0) / 1000), timings, catch_up_from: catchUpFrom(plan), seat_state_to: seatTo, hq_root_to: hqTo,
  });
  writeJson(join(target, '.restored', 'restore-receipt.json'), receipt);
  ledgerRow('restore', head.id, full.id, timings.reduce((s, t) => s + t.bytes, 0), receipt.restore_sec as number, receipt.restored ? 'OK' : 'FAIL', receipt.msg_last_id as number | null, `incr=${plan.incr.length} tail=${plan.tail?.id ?? '-'} gaps=${(receipt.gaps as string[]).length} qc=${receipt.quick_check} target=${target}`);
  console.log(JSON.stringify({ ...receipt, timings: undefined, catch_up_from: undefined }));
  if (!receipt.restored) process.exitCode = 1;
}

/** Ledger-by-ledger diff of two state roots (HQ vs a restore): rows · last record time · files — the catch-up list. */
function diffState(a: string, b: string, json: boolean) {
  const policy = loadPolicy(); const nowMs = Date.now();
  const board = existsSync(join(a, 'release/current-board.json')) ? readFileSync(join(a, 'release/current-board.json'), 'utf8') : null;
  const set = resolveSets(policy, readFileSync(graphFile(policy), 'utf8'), board);
  const A = stampItems(a, set, policy, nowMs); const B = stampItems(b, set, policy, nowMs);
  const rows = set.map((it, i) => {
    const x = A[i]; const y = B[i];
    const lagMin = x.lastRecordAt && y.lastRecordAt ? Math.round((Date.parse(x.lastRecordAt) - Date.parse(y.lastRecordAt)) / 60000) : null;
    const verdict = !x.present ? 'absent-at-hq' : !y.present ? 'MISSING' : (x.rows !== null && y.rows !== null && x.rows !== y.rows) || (lagMin !== null && lagMin > 0) || x.files !== y.files ? 'BEHIND' : 'same';
    return { path: it.path, tier: it.tier, verdict, hq: x, restored: y, rowsBehind: x.rows !== null && y.rows !== null ? x.rows - y.rows : null, lagMin };
  });
  const out = { schema: 'hq-backup-chain-diff@1', at: new Date(nowMs).toISOString(), hq: a, restored: b, summary: { same: rows.filter((r) => r.verdict === 'same').length, behind: rows.filter((r) => r.verdict === 'BEHIND').length, missing: rows.filter((r) => r.verdict === 'MISSING').length }, rows };
  if (json) console.log(JSON.stringify(out, null, 2));
  else for (const r of rows) console.log(`${r.verdict.padEnd(12)} ${r.tier} ${r.path.padEnd(36)} rows-behind=${r.rowsBehind ?? '-'} lag=${r.lagMin ?? '-'}m files ${r.hq.files}/${r.restored.files}`);
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = new Map<string, string>(); const flags = new Set<string>();
  const valued = ['--target', '--full', '--incr', '--tail', '--max-age-h', '--seat-state-to', '--hq-root-to', '--identity-file', '--hq', '--restored'];
  const known = ['--json', '--alert', '--remote', '--dry-run'];
  for (let i = 0; i < rest.length; i++) {
    if (valued.includes(rest[i]) && rest[i + 1] !== undefined) { a.set(rest[i], rest[i + 1]); i++; }
    else if (known.includes(rest[i])) flags.add(rest[i]);
    // an unknown or value-less argument stops here — a restore that silently ignored «--incr none» would apply the whole chain
    else { console.error(`hq-backup-chain: unknown or incomplete argument: ${rest[i]}`); process.exit(2); }
  }
  try {
    if (cmd === 'full' || cmd === 'incr' || cmd === 'tail') await writeLink(cmd);
    else if (cmd === 'status') await status(flags.has('--json'), flags.has('--alert'), flags.has('--remote'));
    else if (cmd === 'restore') await restore(a, flags);
    else if (cmd === 'diff-state') diffState(a.get('--hq') ?? SRC, a.get('--restored') ?? fail('diff-state: --restored <stateDir> required'), flags.has('--json'));
    else { console.error('usage: hq-backup-chain.ts <full|incr|tail|status [--json] [--alert] [--remote]|restore --target <dir> …|diff-state --restored <dir>>'); process.exitCode = 2; }
  } catch (e) { console.error(String(e)); process.exitCode = 1; }
}
