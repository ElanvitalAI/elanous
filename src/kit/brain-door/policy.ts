// kit/brain-door/policy — graphs/policies/brain-door.yaml (GUARDIAN-BRAIN-ROUTER · 대표 12-04 06:48). Pure parse ⊕ one live loader.
// Every number the door uses lives in the YAML; an invalid file is an error the CLI prints (the door then refuses with it —
// never a silent code default for a money / sign-in decision).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export type HoldClass = 'auth' | 'expired' | 'quota' | 'overload' | 'network' | 'policy' | 'unusable' | 'unknown';
export const HOLD_CLASSES: readonly HoldClass[] = ['auth', 'expired', 'quota', 'overload', 'network', 'policy', 'unusable', 'unknown'];
export type PaceOrderState = 'at_cap' | 'hot' | 'warm' | 'cold' | 'even' | 'unknown';

export interface ProviderRule { readonly usage: string; readonly signin: 'claude' | 'agy' | null; readonly pingRoute: string | null }
export interface RoleRule { readonly use: string | null; readonly grade: string | null }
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
  readonly refreshSec: number;
  readonly pingTimeoutSec: number;
  readonly remoteProbeTimeoutSec: number;
  readonly billingOrder: readonly string[];
  readonly paceOrder: readonly PaceOrderState[];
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
    providers[p] = { usage: r.usage, signin: r.signin === 'claude' || r.signin === 'agy' ? r.signin : null, pingRoute: typeof r.ping_route === 'string' && r.ping_route ? r.ping_route : null };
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
    if (!use === !grade) { errors.push(`${file}: roles.${r}: exactly one of use | grade`); continue; }
    roles[r] = { use, grade };
  }
  const ao = obj(doc.all_out);
  if (typeof ao.card_key !== 'string' || typeof ao.card_owner !== 'string') errors.push(`${file}: all_out.card_key · card_owner: text required`);
  const policy: BrainDoorPolicy = {
    owner: typeof doc.owner === 'string' ? doc.owner : 'GUARDIAN',
    providers, patterns, holdMin, hostScoped,
    flap: { count: num(fl.count, 'failures.flap.count', 1), windowMin: num(fl.window_min, 'failures.flap.window_min'), maxDoublings: num(fl.max_doublings, 'failures.flap.max_doublings') },
    staleAfterMin: num(facts.stale_after_min, 'facts.stale_after_min'),
    refreshSec: num(facts.refresh_sec, 'facts.refresh_sec'),
    pingTimeoutSec: num(obj(doc.probe).ping_timeout_sec, 'probe.ping_timeout_sec', 1),
    remoteProbeTimeoutSec: num(obj(doc.probe).remote_timeout_sec, 'probe.remote_timeout_sec', 1),
    billingOrder, paceOrder,
    paidOnlyWhenSubscriptionsOut: obj(doc.paid).only_when_subscriptions_out !== false,
    failoverMaxPerRun: num(obj(doc.failover).max_per_run, 'failover.max_per_run', 1),
    allOut: { cardKey: String(ao.card_key ?? ''), cardOwner: String(ao.card_owner ?? '') },
    roles,
  };
  return errors.length ? { policy: null, errors } : { policy, errors };
}

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const brainDoorPolicyPath = (repo = REPO): string => join(repo, 'graphs', 'policies', 'brain-door.yaml');

let memo: { path: string; mtimeMs: number; r: { policy: BrainDoorPolicy | null; errors: string[] } } | null = null;
/** The live policy (re-read when the file changes). */
export function loadBrainDoorPolicy(path = brainDoorPolicyPath()): { policy: BrainDoorPolicy | null; errors: string[] } {
  if (!existsSync(path)) return { policy: null, errors: [`${path}: missing`] };
  const mtimeMs = statSync(path).mtimeMs;
  if (memo && memo.path === path && memo.mtimeMs === mtimeMs) return memo.r;
  const r = parseBrainDoorPolicy(readFileSync(path, 'utf8'), path);
  memo = { path, mtimeMs, r };
  return r;
}

/** usage provider → sign-in check (the reverse of providers.*). */
export function signinOfUsage(policy: BrainDoorPolicy, usage: string): 'claude' | 'agy' | null {
  for (const r of Object.values(policy.providers)) if (r.usage === usage && r.signin) return r.signin;
  return null;
}
