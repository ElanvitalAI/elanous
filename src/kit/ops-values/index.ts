// OPS-VALUES-LEDGER-DOORS (0.4.20 P0 · 대표 12-18 19:2x «운영값은 운영 DB(원장)를 보는 구조로 · YAML 은 규칙·범위만 · 운영 DB 로 조정
// 가능한 것은 PR 이 생기지 않게» ⊕ 19:3x «원장 → 캐시 YAML(병합 스냅샷) → 독자»). Rule = graphs/policies/ops-values.yaml.
//
// Pure core: the registry (which keys · type · range · deferred keys) · a write check · the overlay (YAML default ← ledger value) ·
// the expiry points a transition must stay valid across. No I/O here — store.ts (the world.db tables) and live.ts (reader hook · door).
// Direct money writes stay deferred unless CEO-quoted at the write door; the signed phase hand budget can also lower its YAML cap through phase set.
// Budgets and paid counts require a CEO quote at the write door. Rate maps remain deferred.
// 세 얼굴: 관측 = `eln ops-value show/history` · 판단 근거 = the registry ⊕ the ledger row · 수복과 인계 = refusal named (key · range).

export const OPS_VALUE_TYPES = ['int', 'paid-int', 'number', 'money', 'bool', 'string', 'map-int', 'map-number'] as const;
export type OpsValueType = (typeof OPS_VALUE_TYPES)[number];
export type OpsValue = number | boolean | string | Readonly<Record<string, number>>;
export interface OpsKeyRule {
  /** the registry key as written (`burst-actuators.yaml#hand_pool.max_hands` · `llm/mix.yaml#mix.*.*`) */
  readonly pattern: string;
  readonly file: string;
  readonly path: readonly string[];
  readonly type: OpsValueType;
  /** Where an operating value is read; absent on legacy unclassified rows.
   * Headquarters only, carried by launch, or read by a body from its own policy copy. */
  readonly reach?: 'headquarters' | 'launch' | 'body';
  readonly currency?: 'KRW' | 'USD';
  readonly min?: number;
  readonly max?: number;
  readonly sum?: number;
  /** string keys that name a comma-separated list: each member must be one of these */
  readonly allowed?: readonly string[];
  readonly owner?: string;
  /** which way gives more room (capacity keys only): `up` = a larger value, `down` = a smaller one */
  readonly wider?: 'up' | 'down';
  /** turning it on (true) takes the same signature as money */
  readonly onNeedsCeo?: true;
  /** VALUE-END-IS-ASKED: a value of an answering seat stays past its end until a seat says keep or let go */
  readonly keepUntilAnswered?: true;
  /** members of a list value that end at their time all the same (the paid ones) */
  readonly endsAnyway?: readonly string[];
  /** who reads it, in words, for the letter about its end */
  readonly what?: string;
}
export interface EndedRefusals { readonly windowMin: number; readonly atLeast: number; readonly times: number; readonly endedWithinMin: number }
export interface OpsRegistry {
  readonly alarmFile?: string;
  /** hours before a value expires back to a narrower default that its owner is told · absent = nobody is told */
  readonly expiryNoticeHours?: number;
  /** hours before a value goes back to the default that its writer is told, when the ask above went to somebody else or to nobody · absent = nobody is told */
  readonly expiryLastCallHours?: number;
  /** a letter about ending values takes along what ends within so many more hours */
  readonly expiryGatherHours?: number;
  /** seats that read a letter and answer it: only their values wait for an answer (`keep_until_answered`) */
  readonly answeringSeats?: readonly string[];
  /** when a rise of one refusal is put beside a value that has just ended */
  readonly endedRefusals?: EndedRefusals;
  readonly writers: readonly string[];
  readonly keys: readonly OpsKeyRule[];
  /** keys that are operating values but NOT ledger-adjustable yet → the door refuses them by name */
  readonly deferred: Readonly<Record<string, string>>;
}

/** Report every destination, failing closed for incomplete or invalid coverage. */
export function requireOpsReach(registry: OpsRegistry): readonly { key: string; reach: 'headquarters' | 'launch' | 'body' }[] {
  const missing = registry.keys.filter(rule => rule.reach !== 'headquarters' && rule.reach !== 'launch' && rule.reach !== 'body').map(rule => rule.pattern);
  if (missing.length) throw new Error(`ops-values.yaml: missing reach: ${missing.join(', ')}`);
  return registry.keys.map(rule => ({ key: rule.pattern, reach: rule.reach as 'headquarters' | 'launch' | 'body' }));
}

/** A launch classification is valid only for a key the real launcher carries. */
export function requireLaunchReach(registry: OpsRegistry, launchKeys: readonly string[]): void {
  const sent = new Set(launchKeys);
  const missing = registry.keys.filter(rule => rule.reach === 'launch' && !sent.has(rule.pattern)).map(rule => rule.pattern);
  if (missing.length) throw new Error(`ops-values.yaml: launch values not carried: ${missing.join(', ')}`);
}

/** A server body must never read a headquarters-only value. */
export function requireBodyReach(registry: OpsRegistry, keyOrFile: string): void {
  const hq = registry.keys
    .filter(rule => rule.reach === 'headquarters' && (rule.pattern === keyOrFile || rule.file === keyOrFile))
    .map(rule => rule.pattern);
  if (hq.length) throw new Error(`ops-values.yaml: server body cannot read headquarters-only value: ${hq.join(', ')}`);
}

/** Check all registered values, the launch manifest, and the values read by a remote body. */
export function requireReachCheck(registry: OpsRegistry, _previous: OpsRegistry, launchKeys: readonly string[], bodyReads: readonly string[]): void {
  requireOpsReach(registry);
  requireLaunchReach(registry, launchKeys);
  const unregistered = bodyReads.filter(key => !ruleFor(registry, key));
  if (unregistered.length) throw new Error(`ops-values.yaml: unregistered values read by remote body: ${unregistered.join(', ')}`);
  const unclassified = bodyReads.filter(key => ruleFor(registry, key)?.reach === undefined);
  if (unclassified.length) throw new Error(`ops-values.yaml: unclassified values read by remote body: ${unclassified.join(', ')}`);
  const forbidden = bodyReads.filter(key => ruleFor(registry, key)?.reach === 'headquarters');
  if (forbidden.length) throw new Error(`ops-values.yaml: headquarters-only values read by remote body: ${forbidden.join(', ')}`);
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Split `<file>#<a.b.c>` · null when malformed. */
export function splitKey(key: string): { file: string; path: string[] } | null {
  const i = key.indexOf('#');
  if (i <= 0 || i === key.length - 1) return null;
  const file = key.slice(0, i).trim();
  const path = key.slice(i + 1).split('.').map(s => s.trim());
  if (!file || path.some(s => !s)) return null;
  return { file, path };
}

/** Parse graphs/policies/ops-values.yaml. Throws naming the key on any invalid row (a broken rule is never half-read). */
export function parseOpsRegistry(doc: unknown): OpsRegistry {
  if (!isObj(doc) || doc.version !== 1) throw new Error('ops-values.yaml: version must be 1');
  const writers = Array.isArray(doc.writers) ? doc.writers.filter((w): w is string => typeof w === 'string').map(w => w.toUpperCase()) : [];
  if (!writers.length) throw new Error('ops-values.yaml: writers must list at least one seat');
  const keys: OpsKeyRule[] = [];
  for (const [pattern, raw] of Object.entries(isObj(doc.keys) ? doc.keys : {})) {
    const sp = splitKey(pattern);
    if (!sp) throw new Error(`ops-values.yaml: key ${pattern} must be <file>#<dotted.path>`);
    const r = isObj(raw) ? raw : {};
    if (r.reach !== undefined && r.reach !== 'headquarters' && r.reach !== 'launch' && r.reach !== 'body') throw new Error(`ops-values.yaml: keys.${pattern}.reach must be headquarters, launch, or body`);
    if (!(OPS_VALUE_TYPES as readonly string[]).includes(String(r.type))) throw new Error(`ops-values.yaml: keys.${pattern}.type must be ${OPS_VALUE_TYPES.join(' | ')}`);
    const num = (k: string): number | undefined => {
      if (r[k] === undefined) return undefined;
      if (typeof r[k] !== 'number' || !Number.isFinite(r[k])) throw new Error(`ops-values.yaml: keys.${pattern}.${k} must be a number`);
      return r[k] as number;
    };
    const allowed = Array.isArray(r.allowed) ? r.allowed.filter((x): x is string => typeof x === 'string' && !!x) : undefined;
    if (r.allowed !== undefined && !allowed?.length) throw new Error(`ops-values.yaml: keys.${pattern}.allowed must list strings`);
    if (r.wider !== undefined && r.wider !== 'up' && r.wider !== 'down') throw new Error(`ops-values.yaml: keys.${pattern}.wider must be up | down`);
    const currency = r.type === 'money' ? r.currency : undefined;
    const min = num('min'), max = num('max');
    if (r.type === 'paid-int' && (min === undefined || min < 0 || !Number.isSafeInteger(min) || !Number.isSafeInteger(max)))
      throw Error(`Invalid paid count bounds for ${pattern}`);
    if (r.type === 'money' && ((currency !== 'KRW' && currency !== 'USD') || min === undefined ||
        max === undefined || min < 0 || (currency === 'KRW' && (!Number.isSafeInteger(min) || !Number.isSafeInteger(max)))))
      throw Error(`Invalid money currency or bounds for ${pattern}`);
    const rule: OpsKeyRule = {
      pattern, file: sp.file, path: sp.path, type: r.type as OpsValueType, min, max, sum: num('sum'),
      ...(r.reach === 'headquarters' || r.reach === 'launch' || r.reach === 'body' ? { reach: r.reach } : {}),
      ...(currency === 'KRW' || currency === 'USD' ? { currency } : {}),
      ...(r.on_needs_ceo === true ? { onNeedsCeo: true as const } : {}),
      ...(allowed ? { allowed } : {}), owner: typeof r.owner === 'string' ? r.owner : undefined,
      ...(r.wider === 'up' || r.wider === 'down' ? { wider: r.wider } : {}),
    };
    if (r.keep_until_answered === true) {
      const paid = (allowed ?? []).filter(m => /^paid/u.test(m)), ends = Array.isArray(r.ends_anyway) ? r.ends_anyway.filter((x): x is string => typeof x === 'string') : [];
      if (sp.path.includes('*')) throw new Error(`ops-values.yaml: keys.${pattern}: keep_until_answered needs a key of its own, not a pattern`);
      if (isProtectedOpsKey(rule)) throw new Error(`ops-values.yaml: keys.${pattern}: money, paid counts, the CEO's values, secrets and permissions end at their time (keep_until_answered)`);
      if (paid.some(m => !ends.includes(m))) throw new Error(`ops-values.yaml: keys.${pattern}: paid members must be in ends_anyway: ${paid.filter(m => !ends.includes(m)).join(', ')}`);
      Object.assign(rule, { keepUntilAnswered: true, ...(ends.length ? { endsAnyway: ends } : {}) });
    } else if (r.ends_anyway !== undefined) throw new Error(`ops-values.yaml: keys.${pattern}: ends_anyway belongs to keep_until_answered`);
    if (typeof r.what === 'string' && r.what.trim()) Object.assign(rule, { what: r.what.trim() });
    if (rule.min !== undefined && rule.max !== undefined && rule.min > rule.max) throw new Error(`ops-values.yaml: keys.${pattern} min above max`);
    keys.push(rule);
  }
  const deferred: Record<string, string> = {};
  for (const [k, why] of Object.entries(isObj(doc.deferred) ? doc.deferred : {})) {
    if (!splitKey(k)) throw new Error(`ops-values.yaml: deferred ${k} must be <file>#<dotted.path>`);
    if (keys.some(r => r.pattern === k)) throw new Error(`ops-values.yaml: ${k} is both a key and deferred`);
    deferred[k] = String(why ?? '');
  }
  const notice = doc.expiry_notice_hours;
  if (notice !== undefined && (typeof notice !== 'number' || !(notice > 0))) throw new Error('ops-values.yaml: expiry_notice_hours must be a positive number');
  const last = doc.expiry_last_call_hours;
  if (last !== undefined && (typeof last !== 'number' || !(last > 0))) throw new Error('ops-values.yaml: expiry_last_call_hours must be a positive number');
  if (doc.alarm_file !== undefined && (typeof doc.alarm_file !== 'string' || !doc.alarm_file.trim())) throw new Error('ops-values.yaml: alarm_file must be a non-empty path');
  const gather = doc.expiry_gather_hours;
  if (gather !== undefined && (typeof gather !== 'number' || !(gather >= 0))) throw new Error('ops-values.yaml: expiry_gather_hours must be a number from 0');
  const seats = Array.isArray(doc.answering_seats) ? doc.answering_seats.filter((s): s is string => typeof s === 'string').map(s => s.toUpperCase()) : [];
  if (!seats.length && keys.some(k => k.keepUntilAnswered)) throw new Error('ops-values.yaml: keep_until_answered needs answering_seats');
  const er = isObj(doc.ended_refusals) ? doc.ended_refusals : null, positive = (k: string): number => {
    const n = er![k]; if (typeof n !== 'number' || !(n > 0)) throw new Error(`ops-values.yaml: ended_refusals.${k} must be a positive number`); return n; };
  const refusals = er ? { endedRefusals: { windowMin: positive('window_min'), atLeast: positive('at_least'), times: positive('times'), endedWithinMin: positive('ended_within_min') } } : {};
  return { writers, keys, deferred, ...refusals, ...(seats.length ? { answeringSeats: seats } : {}), ...(typeof gather === 'number' ? { expiryGatherHours: gather } : {}), ...(typeof doc.alarm_file === 'string' ? { alarmFile: doc.alarm_file } : {}), ...(typeof notice === 'number' ? { expiryNoticeHours: notice } : {}), ...(typeof last === 'number' ? { expiryLastCallHours: last } : {}) };
}

/** The rule a concrete key falls under (exact first, then a `*` pattern of the same length) · null = not an operating value. */
export function ruleFor(reg: OpsRegistry, key: string): OpsKeyRule | null {
  const sp = splitKey(key);
  if (!sp) return null;
  const exact = reg.keys.find(k => k.pattern === key);
  if (exact) return exact;
  return reg.keys.find(k => k.file === sp.file && k.path.length === sp.path.length && k.path.every((s, i) => s === '*' || s === sp.path[i])) ?? null;
}

/** Pure: the value at `path` in a parsed YAML document (undefined = absent). */
export function getPath(doc: unknown, path: readonly string[]): unknown {
  let cur: unknown = doc;
  for (const seg of path) { if (!isObj(cur)) return undefined; cur = cur[seg]; }
  return cur;
}

/** Pure: a copy of `doc` with `path` set to `value` (only along existing objects — the overlay never adds structure). */
export function setPath(doc: unknown, path: readonly string[], value: unknown): unknown {
  if (!path.length) return value;
  if (!isObj(doc)) return doc;
  const [head, ...rest] = path as [string, ...string[]];
  if (!(head in doc)) return doc;
  return { ...doc, [head]: setPath(doc[head], rest, value) };
}

/** Parse a CLI value for a rule's type: numbers · true/false · JSON maps. Throws with the expected shape. */
export function parseValueText(rule: OpsKeyRule, text: string): OpsValue {
  const t = text.trim();
  switch (rule.type) {
    case 'money': case 'paid-int': case 'int': case 'number': { const n = Number(t); if (t === '' || !Number.isFinite(n)) throw new Error(`${rule.pattern}: ${text} is not a number`); return n; }
    case 'bool': if (t === 'true' || t === 'false') return t === 'true'; throw new Error(`${rule.pattern}: expects true | false`);
    case 'string': return t;
    default: {
      let v: unknown;
      try { v = JSON.parse(t); } catch { throw new Error(`${rule.pattern}: expects a JSON map like '{"a":1,"b":2}'`); }
      if (!isObj(v)) throw new Error(`${rule.pattern}: expects a JSON map`);
      return v as Record<string, number>;
    }
  }
}

/** Pure: is `value` acceptable for `rule` given the YAML default at that path? error null = valid. Never clamps silently. */
export function checkValue(rule: OpsKeyRule, key: string, value: unknown, yamlDefault: unknown): string | null {
  if (yamlDefault === undefined) return `${key}: no such path in graphs/policies/${rule.file} (the overlay never adds structure) — refused`;
  const range = (n: number, what: string): string | null => {
    if ((rule.type.endsWith('int') || rule.currency === 'KRW') && !Number.isInteger(n)) return `${what}=${n} must be a whole number — refused`;
    if ((rule.min !== undefined && n < rule.min) || (rule.max !== undefined && n > rule.max)) return `${what}=${n} outside [${rule.min ?? '-∞'}, ${rule.max ?? '∞'}] (ops-values.yaml ${rule.pattern}) — refused`;
    return null;
  };
  switch (rule.type) {
    case 'money': case 'paid-int': case 'int': case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${key} must be a number`;
      return range(value, key);
    case 'bool': return typeof value === 'boolean' ? null : `${key} must be true | false`;
    case 'string': {
      if (typeof value !== 'string' || value.length === 0) return `${key} must be a non-empty string`;
      if (!rule.allowed) return null;
      const members = value.split(',').map(s => s.trim()).filter(Boolean);
      if ((rule.min !== undefined && members.length < rule.min) || (rule.max !== undefined && members.length > rule.max)) return `${key}: ${members.length} members outside [${rule.min ?? 0}, ${rule.max ?? '∞'}] — refused`;
      if (new Set(members).size !== members.length) return `${key}: repeated member — refused`;
      const bad = members.find(m => !rule.allowed!.includes(m));
      return bad ? `${key}: ${bad} is not in [${rule.allowed.join(' · ')}] — refused` : null;
    }
    default: {
      if (!isObj(value)) return `${key} must be a map`;
      let total = 0;
      for (const [k, v] of Object.entries(value)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) return `${key}.${k} must be a number`;
        const e = range(v, `${key}.${k}`); if (e) return e;
        total += v;
      }
      if (rule.sum !== undefined && Math.abs(total - rule.sum) > 1e-9) return `${key}: members sum to ${total}, must be ${rule.sum} — refused`;
      return null;
    }
  }
}

/** One ledger value as the overlay and the cache carry it. */
export interface OpsValueRow {
  readonly key: string;
  readonly value: OpsValue;
  readonly rev: number;
  readonly by: string;
  readonly why: string;
  readonly until: string | null;
  readonly setAt: string;
  /** Present only on verified phase budget rows from the world ledger. */
  readonly signature?: string;
  readonly previous?: OpsValueRow | null;
  /** true = its writer said it may end at `until`, nobody is asked · false = its writer was told that a marked key waits for an answer · absent = older than that rule */
  readonly ends?: boolean;
  /** what stays past `until` while nobody has answered (markKept) */
  readonly keep?: OpsValue;
}

/** VALUE-END-IS-ASKED, pure: the rows of keys that wait for an answer carry what stays after their end. 12-30 15:00 the list of brains for rented servers ended
 *  and placements fell from 182 an hour to 1. A temporary value on top of another one, one of a loop, and one whose writer said it may end, end at their time. */
export function markKept(reg: OpsRegistry, rows: readonly OpsValueRow[]): readonly OpsValueRow[] {
  const rules = new Map(reg.keys.filter(k => k.keepUntilAnswered).map(k => [k.pattern, k]));
  if (!rules.size) return rows;
  return rows.map(r => {
    const rule = rules.get(r.key);
    // `ends` unknown = written before this rule stood: it ends as it promised. What switches something off (0, false, nothing) never outlives its end.
    if (!rule || r.until === null || r.ends !== false || r.value === 0 || r.value === false || r.previous || r.signature || !reg.answeringSeats?.includes(r.by)) return r;
    const keep = rule.endsAnyway && typeof r.value === 'string' ? r.value.split(',').map(m => m.trim()).filter(m => m && !rule.endsAnyway!.includes(m)).join(',') : r.value;
    return keep === '' ? r : { ...r, keep };
  });
}
/** Pure: what a live row gives at `nowMs`: its value, or what stays of it past its end. */
export const standing = (r: Pick<OpsValueRow, 'until' | 'value' | 'keep'>, nowMs: number): OpsValue => r.keep !== undefined && r.until !== null && Date.parse(r.until) <= nowMs ? r.keep : r.value;

/** Pure: a row is live at `nowMs` (no until, until still ahead, or it waits for an answer). */
export const rowLive = (r: Pick<OpsValueRow, 'until' | 'keep'>, nowMs: number): boolean => r.until === null || Date.parse(r.until) > nowMs || r.keep !== undefined;

/** The cache snapshot — a derived artifact of the ledger (observation · the follow-up remote path reads it). Readers read the ledger. */
export interface OpsCache {
  readonly rev: number;
  readonly fetchedAt: string;
  readonly source: string;
  readonly checksum: string;
  readonly values: readonly OpsValueRow[];
}

export { cacheChecksum } from './checksum.js';

export interface OverlayResult {
  readonly doc: unknown;
  /** keys whose ledger value replaced the YAML default */
  readonly applied: readonly { key: string; rev: number; value: OpsValue }[];
  /** rows cut to this build's range, and rows skipped (no longer registered · wrong shape · path gone — the YAML default wins) */
  readonly notes: readonly string[];
}

/** A verified phase budget has a numeric rule bounded by the human-owned YAML itself.
 * Ordinary ops-value set/unset still see the deferred key and cannot change money without CEO quote. */
export function phaseBudgetRule(reg: OpsRegistry, key: string, cap: unknown): OpsKeyRule | null {
  const sp = splitKey(key);
  const existing = ruleFor(reg, key);
  if (!sp || (!Object.hasOwn(reg.deferred, key) && existing?.type !== 'money') || typeof cap !== 'number' || !Number.isFinite(cap)) return null;
  return { ...sp, pattern: key, type: 'number', min: 0, max: cap };
}

export const requiresMoneyApproval = (rule: OpsKeyRule): boolean => rule.type === 'money' || rule.type === 'paid-int';

const SECRET_OR_PERMISSION_KEY = /(?:^|[.#_-])(secrets?|tokens?|passwords?|passphrases?|api_?keys?|credentials?|permissions?|perms?|rights?|auth_?levels?|acl|sudo)(?:$|[.#_-])/iu;

/** Pure: true when a key names a secret or permission value that no organ may change. */
export const isSecretOrPermissionKey = (key: string): boolean => SECRET_OR_PERMISSION_KEY.test(key);

/** Pure: true when a registered rule is protected (money, paid-int, CEO switch, CROWN-owned, secret, or permission). */
export function isProtectedOpsKey(rule: Pick<OpsKeyRule, 'pattern' | 'file' | 'type' | 'onNeedsCeo' | 'owner'>): boolean {
  if (requiresMoneyApproval(rule as OpsKeyRule)) return true;
  if (rule.onNeedsCeo === true || rule.owner === 'CROWN') return true;
  return isSecretOrPermissionKey(rule.pattern) || isSecretOrPermissionKey(rule.file);
}

export function boundedMoney(rule: OpsKeyRule, value: unknown): unknown {
  if (!requiresMoneyApproval(rule) || typeof value !== 'number' || !Number.isFinite(value)) return value;
  return Math.max(rule.min!, Math.min(rule.max!, rule.currency === 'KRW' || rule.type === 'paid-int' ? Math.trunc(value) : value));
}

/** OPS-VALUE-KEPT-IN-RANGE: what this build uses for a value outside its range — the nearest end, not the YAML default. 12-24: an install allowed
 *  40 relay seats, the relay still running the build before it knew at most 32, and it fell to its default of 3. Money keeps its own bounds. */
export function usedValue(rule: OpsKeyRule, value: unknown): unknown {
  if ((rule.type !== 'int' && rule.type !== 'number') || typeof value !== 'number' || !Number.isFinite(value)) return boundedMoney(rule, value);
  return Math.max(rule.min ?? value, Math.min(rule.max ?? value, value));
}

/** Pure: the YAML document of `file` with every live ledger value of that file on top (never adds structure · never throws). */
export function applyOverlay(reg: OpsRegistry, file: string, doc: unknown, rows: readonly OpsValueRow[], nowMs: number): OverlayResult {
  let out = doc;
  const applied: { key: string; rev: number; value: OpsValue }[] = [];
  const notes: string[] = [];
  for (const rule of reg.keys) {
    if (rule.file !== file || !requiresMoneyApproval(rule)) continue;
    const fallback = getPath(doc, rule.path);
    const bounded = boundedMoney(rule, fallback);
    if (bounded !== fallback) out = setPath(out, rule.path, bounded);
  }
  for (const row of markKept(reg, rows)) {
    let r: OpsValueRow | null | undefined = row;
    while (r && !rowLive(r, nowMs)) r = r.previous;
    if (!r) continue;
    const sp = splitKey(r.key);
    if (!sp || sp.file !== file) continue;
    const rule = r.signature ? phaseBudgetRule(reg, r.key, getPath(doc, sp.path)) : ruleFor(reg, r.key);
    if (!rule) { notes.push(`${r.key}: no longer registered — YAML default`); continue; }
    const given = standing(r, nowMs), value = usedValue(rule, given) as OpsValue;
    const err = checkValue(rule, r.key, value, getPath(doc, sp.path));
    if (err) { notes.push(`${err.replace(/ — refused$/, '')} — ledger rev ${r.rev} skipped, YAML default`); continue; }
    if (value !== given) notes.push(`cut to ${String(value)}: ${r.key}=${String(given)} outside [${rule.min ?? '-∞'}, ${rule.max ?? '∞'}] of this build — ledger rev ${r.rev}`);
    out = setPath(out, sp.path, value);
    applied.push({ key: r.key, rev: r.rev, value });
  }
  return { doc: out, applied, notes };
}

/** Pure: the moments the effective values of `file` change by themselves (each live row's until) — a transition must leave the
 *  policy valid now AND after every one of them (r1 must 3). */
export function expiryPoints(rows: readonly OpsValueRow[], file: string, nowMs: number): number[] {
  const out = new Set<number>();
  for (const row of rows) {
    if (splitKey(row.key)?.file !== file) continue;
    for (let r: OpsValueRow | null | undefined = row; r; r = r.previous) {
      if (r.until === null) continue;
      const t = Date.parse(r.until);
      if (Number.isFinite(t) && t > nowMs) out.add(t + 1);
    }
  }
  return [...out].sort((a, b) => a - b);
}
