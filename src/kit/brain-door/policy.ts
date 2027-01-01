// kit/brain-door/policy — graphs/policies/brain-door.yaml (GUARDIAN-BRAIN-ROUTER · 대표 12-04 06:48). Pure parse ⊕ one live loader.
// Every number the door uses lives in the YAML; an invalid file is an error the CLI prints (the door then refuses with it —
// never a silent code default for a money / sign-in decision).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { opsValuesSig, withOpsValuesText } from '../ops-values/reader.js';

export type HoldClass = 'auth' | 'expired' | 'quota' | 'overload' | 'network' | 'policy' | 'unusable' | 'unknown';
export const HOLD_CLASSES: readonly HoldClass[] = ['auth', 'expired', 'quota', 'overload', 'network', 'policy', 'unusable', 'unknown'];
export type PaceOrderState = 'at_cap' | 'hot' | 'warm' | 'cold' | 'even' | 'unknown';

export interface ProviderRule { readonly usage: string; readonly signin: 'claude' | 'agy' | null; readonly pingRoute: string | null; /** the `eln mission run --agent` this provider pays for (null = no mission body) */ readonly mission?: string | null;
  /** each host signs this vendor in by itself, maybe to another account — the usage snapshot speaks only for the host that took it */ readonly hostLogin?: boolean }
export const CODEX_EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh'];
export interface RoleRule { readonly use: string | null; readonly grade: string | null;
  /** route ids in the order to try (one comma-separated ops value) */ readonly order?: readonly string[] | null;
  /** a payer burning faster than its window goes after the others */ readonly overPaceLast?: boolean;
  /** rank the brains that remain by fit (policy `fit`) instead of the listed order alone */ readonly fit?: boolean;
  /** a brain whose sign-in was never measured on the host is not offered */ readonly signinRequired?: boolean;
  /** a job that may run for a long time: a nearly full account takes it last */ readonly long?: boolean;
  /** routes of `order` whose account thinks only as a session HQ holds (its login never leaves HQ) */ readonly relayOnly?: readonly string[];
  /** codex `model_reasoning_effort` for the work of this role (absent = the CLI's own) */ readonly codexEffort?: string;
  /** route id → the effort a repair body asks of that model when nobody chose one (absent = the model's own default) */ readonly modelEffort?: Readonly<Record<string, string>> }
export interface BrainDoorPolicy {
  readonly owner: string;
  /** catalog provider → usage provider ⊕ sign-in check. */
  readonly providers: Readonly<Record<string, ProviderRule>>;
  readonly patterns: Readonly<Partial<Record<HoldClass, readonly RegExp[]>>>;
  /** minutes · null = until a newer ok / sign-in fact (quota: until the parsed reset, else this many minutes). */
  readonly holdMin: Readonly<Record<HoldClass, number | null>>;
  readonly hostScoped: ReadonlySet<HoldClass>;
  readonly flap: { readonly count: number; readonly windowMin: number; readonly maxDoublings: number };
  readonly staleAfterMin: number;
  readonly clockSkewSec?: number;
  /** a measured window with room ends a quota hold this long after the failure */
  readonly roomClearsAfterMin?: number;
  readonly refreshSec: number;
  readonly pingTimeoutSec: number;
  readonly remoteProbeTimeoutSec: number;
  readonly billingOrder: readonly string[];
  readonly paceOrder: readonly PaceOrderState[];
  /** how often each vendor account of this host is measured through its own login */
  readonly loginUsageMin?: number;
  /** one alarm per account that answers at 100 % · absent = no alarm */
  readonly paidSuspectCardKey?: string;
  /** what each brain family can and must not do, and how the rest are ranked (absent = listed order) */
  readonly fit?: { readonly families: Readonly<Record<string, { readonly has: readonly string[]; readonly never: readonly string[] }>>; readonly nearResetHours: number; /** % of a subscription window one run uses, until the next snapshot shows it */ readonly runPct: number;
    readonly success: { readonly windowDays: number; readonly minRuns: number; readonly gapPct: number; /** times the brain gave no answer since its last result, on one server or on this many servers, after which it gets one new goal at a time there or everywhere (0 = never) */ readonly oneAtATimeAfter: number; /** at most this many at once for such a brain when no other can take the work */ readonly aloneMax: number; /** causes of a goal or a host: no run of the brain */ readonly notTheBrain: readonly string[]; /** causes that say the brain gave no answer */ readonly brainFaults: readonly string[] } };
  /** used percent from which an account takes new long work only when no other subscription can */
  readonly nearFullPercent?: number;
  /** from this used % of a five-hour window on, a brain gets at most this share (0–1) of the running long work while another can take it */
  readonly shortWindow?: { readonly mixAtPercent: number; readonly share: number };
  readonly paidOnlyWhenSubscriptionsOut: boolean;
  readonly failoverMaxPerRun: number;
  readonly allOut: { readonly cardKey: string; readonly cardOwner: string };
  readonly roles: Readonly<Record<string, RoleRule>>;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

export function parseBrainDoorPolicy(text: string, file = 'brain-door.yaml'): { policy: BrainDoorPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown>;
  try { doc = obj(parse(text)); } catch (e) { return { policy: null, errors: [`${file}: yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  const num = (v: unknown, key: string, min = 0): number => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min) { errors.push(`${file}: ${key}: number ≥ ${min} required`); return min; }
    return v;
  };
  if (doc.version !== 1) errors.push(`${file}: version: 1 required`);
  const providers: Record<string, ProviderRule> = {};
  for (const [p, v] of Object.entries(obj(doc.providers))) {
    const r = obj(v);
    if (typeof r.usage !== 'string' || !r.usage) { errors.push(`${file}: providers.${p}.usage: text required`); continue; }
    if (r.signin !== undefined && r.signin !== 'claude' && r.signin !== 'agy') errors.push(`${file}: providers.${p}.signin: claude | agy`);
    providers[p] = { usage: r.usage, signin: r.signin === 'claude' || r.signin === 'agy' ? r.signin : null, pingRoute: typeof r.ping_route === 'string' && r.ping_route ? r.ping_route : null, mission: typeof r.mission === 'string' && r.mission ? r.mission : null, hostLogin: r.host_login === true };
  }
  if (!Object.keys(providers).length) errors.push(`${file}: providers: required map`);
  const f = obj(doc.failures);
  const patterns: Partial<Record<HoldClass, RegExp[]>> = {};
  for (const [c, list] of Object.entries(obj(f.patterns))) {
    if (!(HOLD_CLASSES as readonly string[]).includes(c)) { errors.push(`${file}: failures.patterns.${c}: unknown class`); continue; }
    patterns[c as HoldClass] = strs(list).flatMap(s => { try { return [new RegExp(s, 'iu')]; } catch { errors.push(`${file}: failures.patterns.${c}: bad regex ${s}`); return []; } });
  }
  const holdRaw = obj(f.hold_min);
  const holdMin = {} as Record<HoldClass, number | null>;
  for (const c of HOLD_CLASSES) {
    const v = holdRaw[c];
    if (v === null) holdMin[c] = null;
    else holdMin[c] = num(v, `failures.hold_min.${c}`);
  }
  const hostScoped = new Set(strs(f.host_scoped).filter((c): c is HoldClass => (HOLD_CLASSES as readonly string[]).includes(c)));
  const fl = obj(f.flap);
  const facts = obj(doc.facts);
  const order = obj(doc.order);
  const paceOrder = strs(order.pace) as PaceOrderState[];
  if (!paceOrder.length) errors.push(`${file}: order.pace: required list`);
  const billingOrder = strs(order.billing);
  if (!billingOrder.length) errors.push(`${file}: order.billing: required list`);
  const roles: Record<string, RoleRule> = {};
  for (const [r, v] of Object.entries(obj(doc.roles))) {
    const x = obj(v);
    const use = typeof x.use === 'string' ? x.use : null; const grade = typeof x.grade === 'string' ? x.grade : null;
    const order = typeof x.order === 'string' ? x.order.split(',').map(s => s.trim()).filter(Boolean) : null;
    if ([use, grade, order?.length].filter(Boolean).length !== 1) { errors.push(`${file}: roles.${r}: exactly one of use | grade | order`); continue; }
    const effort = x.codex_effort;
    if (effort !== undefined && !CODEX_EFFORTS.includes(effort as string)) { errors.push(`${file}: roles.${r}.codex_effort: one of ${CODEX_EFFORTS.join(' | ')}`); continue; }
    const modelEffort = obj(x.model_effort);
    if (x.model_effort !== undefined && (!Object.keys(modelEffort).length || Object.values(modelEffort).some(e => !CODEX_EFFORTS.includes(e as string)))) { errors.push(`${file}: roles.${r}.model_effort: a map of route id to ${CODEX_EFFORTS.join(' | ')}`); continue; }
    const relayOnly = strs(x.relay_only);
    if (x.relay_only !== undefined && !relayOnly.length) { errors.push(`${file}: roles.${r}.relay_only: a list of route ids`); continue; }
    roles[r] = { use, grade, order, relayOnly, overPaceLast: x.over_pace_last === true, signinRequired: x.signin_required === true, fit: x.rank === 'fit', long: x.long === true, ...(effort ? { codexEffort: effort as string } : {}), ...(x.model_effort !== undefined ? { modelEffort: modelEffort as Record<string, string> } : {}) };
  }
  const ft = obj(doc.fit), sc = obj(ft.success);
  const families = Object.fromEntries(Object.entries(obj(ft.families)).map(([k, v]) => [k, { has: strs(obj(v).has), never: strs(obj(v).never) }]));
  const ao = obj(doc.all_out);
  if (typeof ao.card_key !== 'string' || typeof ao.card_owner !== 'string') errors.push(`${file}: all_out.card_key · card_owner: text required`);
  const policy: BrainDoorPolicy = {
    owner: typeof doc.owner === 'string' ? doc.owner : 'GUARDIAN',
    providers, patterns, holdMin, hostScoped,
    flap: { count: num(fl.count, 'failures.flap.count', 1), windowMin: num(fl.window_min, 'failures.flap.window_min'), maxDoublings: num(fl.max_doublings, 'failures.flap.max_doublings') },
    staleAfterMin: num(facts.stale_after_min, 'facts.stale_after_min'),
    clockSkewSec: num(facts.clock_skew_tolerance_sec, 'facts.clock_skew_tolerance_sec'),
    roomClearsAfterMin: num(facts.room_clears_quota_after_min, 'facts.room_clears_quota_after_min'),
    refreshSec: num(facts.refresh_sec, 'facts.refresh_sec'),
    pingTimeoutSec: num(obj(doc.probe).ping_timeout_sec, 'probe.ping_timeout_sec', 1),
    remoteProbeTimeoutSec: num(obj(doc.probe).remote_timeout_sec, 'probe.remote_timeout_sec', 1),
    billingOrder, paceOrder,
    loginUsageMin: num(facts.login_usage_min, 'facts.login_usage_min'),
    paidSuspectCardKey: String(obj(doc.paid).suspect_card_key ?? ''),
    ...(doc.fit ? { fit: { families, nearResetHours: num(ft.near_reset_hours, 'fit.near_reset_hours'), runPct: num(ft.run_pct, 'fit.run_pct'), success: { windowDays: num(sc.window_days, 'fit.success.window_days'),
      minRuns: num(sc.min_runs, 'fit.success.min_runs', 1), gapPct: num(sc.gap_pct, 'fit.success.gap_pct'), oneAtATimeAfter: num(sc.one_at_a_time_after ?? 0, 'fit.success.one_at_a_time_after'),
      aloneMax: num(sc.alone_max ?? 1, 'fit.success.alone_max', 1), notTheBrain: strs(sc.not_the_brain), brainFaults: strs(sc.brain_faults) } } } : {}),
    nearFullPercent: num(obj(doc.near_full).percent, 'near_full.percent', 1),
    ...(doc.short_window ? { shortWindow: { mixAtPercent: num(obj(doc.short_window).mix_at_percent, 'short_window.mix_at_percent', 1), share: num(obj(doc.short_window).share, 'short_window.share') } } : {}),
    paidOnlyWhenSubscriptionsOut: obj(doc.paid).only_when_subscriptions_out !== false,
    failoverMaxPerRun: num(obj(doc.failover).max_per_run, 'failover.max_per_run', 1),
    allOut: { cardKey: String(ao.card_key ?? ''), cardOwner: String(ao.card_owner ?? '') },
    roles,
  };
  return errors.length ? { policy: null, errors } : { policy, errors };
}

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const brainDoorPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'brain-door.yaml');

let memo: { path: string; mtimeMs: number; sig: string; r: { policy: BrainDoorPolicy | null; errors: string[] } } | null = null;
/** The live policy (re-read when the file changes). */
export function loadBrainDoorPolicy(path = brainDoorPolicyPath()): { policy: BrainDoorPolicy | null; errors: string[] } {
  if (!existsSync(path)) return { policy: null, errors: [`${path}: missing`] };
  const mtimeMs = statSync(path).mtimeMs;
  const sig = opsValuesSig();
  if (memo && memo.path === path && memo.mtimeMs === mtimeMs && memo.sig === sig) return memo.r;
  const r = parseBrainDoorPolicy(withOpsValuesText('brain-door.yaml', readFileSync(path, 'utf8')), path);
  memo = { path, mtimeMs, sig, r };
  return r;
}

/** usage provider → sign-in check (the reverse of providers.*). */
export function signinOfUsage(policy: BrainDoorPolicy, usage: string): 'claude' | 'agy' | null {
  for (const r of Object.values(policy.providers)) if (r.usage === usage && r.signin) return r.signin;
  return null;
}
