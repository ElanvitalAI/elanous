// ROLE-MODEL-TIERS-MIX ⊕ LLM-POLICY-PHASE-HAND-ORDER (0.4.3 P0 · 대표 12-01 18:0x «역할별 모델 등급도 정해져 있어야 하고, 믹스도
// 있겠죠» → «일단 시작하시죠» · 18:1x «최상이면 codex sol · 조율자 자리는 terra»). The ONE reader of graphs/policies/llm/roles.yaml.
//
// S: who runs which model lived in hands.yaml tiers · uses.yaml review mix · uses.yaml loop-voice agents, none phase-aware —
//    #41426 had to write «revert by hand when codex comes back».
// C: 대표: two phases (codex subscription / none) · a different mix per phase · all YAML · eln OP = codex sol.
// Q: one role → grade → per-phase model table that the hand, review and voice readers derive from, and one phase key?
// A: roles.yaml (actor/use → tier · tier × phase → order · mix · fallback) ⊕ `currentSubscriptionPhase()` (the guardian's codex
//    level sample · min hold · a change = one debug log ⊕ one bus status line) ⊕ `modelFor(actor, phase)` (public — the
//    GUARDIAN-LLM-SUPPLY / ACTOR-DESIRED-STATE-CONTROL cells read it) ⊕ the derivations llm-pack.ts composes into its views.
// 세 얼굴: 관측 = `eln llm policy show` role table ⊕ debug llm-phase/phase-changed ⊕ bus · 판단 근거 = roles.yaml ⊕ llm-state
//          levels · 수복과 인계 = no sample → no-subscription · a STALE sample = unknown → subscription first (credits only on a
//          confirmed exhaustion · GUARDIAN-STATE-STALE-CREDITS 대표 12-02) · lint names file/key.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadLlmPack } from './llm-pack-reader.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map(x => x.trim()) : typeof v === 'string' && v.trim() ? [v.trim()] : []);

export const PHASES = ['subscription', 'no-subscription'] as const;
export type SubscriptionPhase = typeof PHASES[number];
export const isPhase = (v: unknown): v is SubscriptionPhase => (PHASES as readonly unknown[]).includes(v);
/** The uses a roles row may select (the hand tiers · review · author). */
export const ROLE_USES = ['hand-hard', 'hand-medium', 'hand-easy', 'review', 'author', 'op-seat'] as const;
export type RoleUse = typeof ROLE_USES[number];
const LEVEL_ORDER = ['L0', 'L1', 'L2', 'L3'] as const;

/** The parts of the raw pack this module reads (llm-pack.ts LlmPackRaw — kept structural to avoid an import cycle). */
export interface RolesPackRaw { readonly hands: Obj; readonly uses: Obj; readonly roles?: Obj | undefined }

// ── phase ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PhasePolicy { readonly provider: string; readonly fullAt: string; readonly sampleMaxAgeMin: number; readonly minHoldMin: number; readonly default: SubscriptionPhase }
const PHASE_FALLBACK: PhasePolicy = { provider: 'openai-codex', fullAt: 'L3', sampleMaxAgeMin: 30, minHoldMin: 30, default: 'no-subscription' };
export function phasePolicyOf(p: RolesPackRaw): PhasePolicy {
  const ph = isObj(p.roles) && isObj(p.roles.phase) ? p.roles.phase : {};
  const num = (v: unknown, d: number) => (typeof v === 'number' && v >= 0 ? v : d);
  return {
    provider: typeof ph.provider === 'string' && ph.provider.trim() ? ph.provider.trim() : PHASE_FALLBACK.provider,
    fullAt: typeof ph.full_at === 'string' && (LEVEL_ORDER as readonly string[]).includes(ph.full_at) ? ph.full_at : PHASE_FALLBACK.fullAt,
    sampleMaxAgeMin: num(ph.sample_max_age_min, PHASE_FALLBACK.sampleMaxAgeMin),
    minHoldMin: num(ph.min_hold_min, PHASE_FALLBACK.minHoldMin),
    default: isPhase(ph.default) ? ph.default : PHASE_FALLBACK.default,
  };
}

/** A guardian llm-state sample: level ids (`<provider>:<account>` · `…:credits`) → level · when it was taken. */
export interface PhaseSample { readonly at: string | null; readonly levels: Readonly<Record<string, { readonly level: string }>> }

/** Pure: the phase the sample wants. subscription = a fresh sample with at least one subscription account of the provider
 *  under full_at · no-subscription = a FRESH sample whose every account is full (a confirmed exhaustion) · no sample at all /
 *  no account of the provider sampled = subscription when this host holds a usable account of the provider (`localAccounts` —
 *  a valid access mirror counts), else no-subscription (nothing says there is one).
 *  GUARDIAN-STATE-STALE-CREDITS (대표 12-02 P0): a STALE sample is unknown, not «exhausted» — the guardian stopped measuring
 *  (12-02: its llm-state froze at «all L3» for 5 h after the codex windows reset, and this judge kept the hands and the review
 *  mix on the paid «no-subscription» column). Unknown → subscription first; credits only on a confirmed exhaustion.
 *  Only the subscription accounts count — `<p>:<a>:credits` and its `:credits:pace` trend are credit rows, never a window. */
export function judgePhase(pol: PhasePolicy, sample: PhaseSample | null, nowMs: number, localAccounts: number | null = null): { want: SubscriptionPhase; why: string } {
  // HAND-BRAIN-KEEP-SUB (대표 12-03 17:5x CROWN-20261203-1750-HAND-MIX «codex 사용량을 거의 안 썼다»): a host without its own guardian
  // (mbp · minih — the guardian samples on HQ only) read «no sample» as «no subscription» and walked every hand onto paid
  // OpenRouter GLM while three mirrored codex accounts sat there. No sample = unknown, not exhausted: the host's own usable
  // accounts of the provider (a valid owner access mirror counts) say there is a subscription.
  const local = (what: string) => (localAccounts !== null && localAccounts > 0
    ? { want: 'subscription' as const, why: `${what} — ${localAccounts} local ${pol.provider} account(s) usable (mirror counts) — subscription first` }
    : { want: 'no-subscription' as const, why: what });
  if (!sample?.at) return local('no guardian level sample');
  const rows = Object.entries(sample.levels).filter(([id]) => id.startsWith(`${pol.provider}:`) && !id.includes(':credits'));
  if (!rows.length) return local(`no ${pol.provider} account in the sample`);
  const age = (nowMs - Date.parse(sample.at)) / 60_000;
  if (!(age <= pol.sampleMaxAgeMin)) return { want: 'subscription', why: `guardian sample ${Number.isFinite(age) ? Math.round(age) : '?'} min old (> ${pol.sampleMaxAgeMin}) — unknown: subscription first (credits only on a confirmed exhaustion)` };
  const full = LEVEL_ORDER.indexOf(pol.fullAt as typeof LEVEL_ORDER[number]);
  const open = rows.filter(([, l]) => { const i = LEVEL_ORDER.indexOf(l.level as typeof LEVEL_ORDER[number]); return i >= 0 && i < full; });
  const list = rows.map(([id, l]) => `${id.slice(pol.provider.length + 1)} ${l.level}`).join(' · ');
  return open.length ? { want: 'subscription', why: `${open.length}/${rows.length} ${pol.provider} under ${pol.fullAt} (${list})` }
    : { want: 'no-subscription', why: `every ${pol.provider} account at/above ${pol.fullAt} (${list})` };
}

export interface PhaseHeld { readonly phase: SubscriptionPhase; readonly since: string; readonly why: string }
/** Pure: apply the minimum hold. A new phase is entered only once the held one is at least min_hold_min old. */
export function holdPhase(prev: PhaseHeld | null, want: { want: SubscriptionPhase; why: string }, nowMs: number, pol: PhasePolicy): PhaseHeld & { readonly changed: boolean; readonly held: boolean } {
  const now = new Date(nowMs).toISOString();
  if (!prev) return { phase: want.want, since: now, why: want.why, changed: want.want !== pol.default, held: false };
  if (prev.phase === want.want) return { ...prev, why: want.why, changed: false, held: false };
  const heldMin = (nowMs - Date.parse(prev.since)) / 60_000;
  if (heldMin < pol.minHoldMin) return { ...prev, why: `held ${Math.round(heldMin)}/${pol.minHoldMin} min — wants ${want.want} (${want.why})`, changed: false, held: true };
  return { phase: want.want, since: now, why: want.why, changed: true, held: false };
}

export interface PhaseNow extends PhaseHeld { readonly changed: boolean; readonly held: boolean; readonly from: SubscriptionPhase | null }
export const phaseStatePath = (stateRoot: string): string => join(stateRoot, 'resource-facts', 'llm-subscription-phase.json');

/** The ports of the live phase (tests inject them). */
export interface PhasePorts {
  readonly now: () => number;
  readonly sample: () => PhaseSample | null;
  readonly readPrev: () => PhaseHeld | null;
  readonly writeNow: (h: PhaseHeld) => void;
  readonly announce: (from: SubscriptionPhase | null, to: PhaseHeld) => void;
  /** Usable subscription accounts of the phase provider on THIS host (owner store ⊕ valid access mirror) · null = unknown. */
  readonly localAccounts?: () => number | null;
}
/** One phase pass: judge ⊕ hold ⊕ (on a change) persist and announce. Never throws. */
export function runPhase(pol: PhasePolicy, ports: PhasePorts): PhaseNow {
  const nowMs = ports.now();
  let prev: PhaseHeld | null = null;
  try { prev = ports.readPrev(); } catch { prev = null; }
  let sample: PhaseSample | null = null;
  try { sample = ports.sample(); } catch { sample = null; }
  let localAccounts: number | null = null;
  try { localAccounts = ports.localAccounts?.() ?? null; } catch { localAccounts = null; }
  const h = holdPhase(prev, judgePhase(pol, sample, nowMs, localAccounts), nowMs, pol);
  const from = prev?.phase ?? (h.changed ? pol.default : null);
  if (!prev || h.changed) { try { ports.writeNow({ phase: h.phase, since: h.since, why: h.why }); } catch { /* the next pass retries */ } }
  if (h.changed) { try { ports.announce(from, h); } catch { /* observation only */ } }
  return { ...h, from };
}

/** The host's usable codex accounts (owner store ⊕ a valid access mirror · an expired mirror is not counted). */
function liveLocalAccounts(provider: string): number | null {
  if (provider !== 'openai-codex') return null;
  try { return (require('../../oauth/codex-account-store.js') as typeof import('../../oauth/codex-account-store.js')).listCodexAccountsInStore().length; } catch { return null; }
}

function livePorts(pol: PhasePolicy = PHASE_FALLBACK): PhasePorts {
  const { elanousStateRoot } = require('../../autopilot/state-paths.js') as typeof import('../../autopilot/state-paths.js');
  const root = elanousStateRoot();
  const path = phaseStatePath(root);
  return {
    now: Date.now,
    sample: () => {
      const d = require('./llm-decide.js') as typeof import('./llm-decide.js');
      const st = d.latestState(d.readLlmPolicyEvents().events);
      return st ? { at: st.at, levels: st.levels } : null;
    },
    readPrev: () => {
      if (!existsSync(path)) return null;
      const j = JSON.parse(readFileSync(path, 'utf8')) as Obj;
      return isPhase(j.phase) && typeof j.since === 'string' ? { phase: j.phase, since: j.since, why: String(j.why ?? '') } : null;
    },
    writeNow: (h) => {
      mkdirSync(join(root, 'resource-facts'), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(h));
      renameSync(tmp, path);
    },
    localAccounts: () => liveLocalAccounts(pol.provider),
    announce: (from, to) => {
      const line = `LLM phase ${from ?? '-'} → ${to.phase} (${to.why}) — hand tiers · implement order · review mix · role models follow graphs/policies/llm/roles.yaml`;
      try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('llm-phase', 'phase-changed', { from, to: to.phase, since: to.since, why: to.why.slice(0, 200) }); } catch { /* fail-open */ }
      try {
        const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
        busPost(root, { type: 'status', from: 'GUARDIAN', body: line, refs: ['llm-phase', `llm-phase:${to.phase}`], key: `llm-phase:${to.phase}:${to.since}` });
      } catch { /* the debug line stays */ }
    },
  };
}

let memo: { at: number; v: PhaseNow } | null = null;
const memoTtlMs = 10_000; // a read cache, not a policy value
/** The live phase (memo 10 s · the guardian ledger read is cached 30 s by llm-decide). Never throws: a failure = the policy default. */
export function currentSubscriptionPhase(p: RolesPackRaw | null, ports?: PhasePorts): PhaseNow {
  const pol = p ? phasePolicyOf(p) : PHASE_FALLBACK;
  if (!ports && memo && Date.now() - memo.at < memoTtlMs) return memo.v;
  let v: PhaseNow;
  try { v = runPhase(pol, ports ?? livePorts(pol)); } catch (e) { v = { phase: pol.default, since: new Date().toISOString(), why: `phase unreadable (${String(e).slice(0, 80)})`, changed: false, held: false, from: null }; }
  if (!ports) memo = { at: Date.now(), v };
  return v;
}
export function resetPhaseMemo(): void { memo = null; }

// ── aliases · tiers · roles ───────────────────────────────────────────────────────────────────────────────────────────

export interface ResolvedModel { readonly alias: string; readonly provider: string; readonly model: string; readonly pays: 'subscription' | 'credits'; readonly runtime: string | null; readonly channel?: 'acp' | null;
  /** FLEET-CAPSULE-MIX: the accounts.yaml provider whose windows pay for this model when it is not the runtime provider (hands.yaml
   *  models.<id>.accounts — `glm` runs on the `zai` plan) · absent = the provider pays for itself. */
  readonly payer?: string | null }
/** A route that runs over ACP (resource-facts engine `<x>-acp`). */
const acpRoute = (r: { engine?: string } | undefined): boolean => typeof r?.engine === 'string' && r.engine.endsWith('-acp');
type Routes = Readonly<Record<string, { provider: string; model: string; cost: string }>>;
type TierMapLookup = (provider: string, tier: string) => string | null;

const liveRoutes = (): Routes => {
  try { return (require('./facts.js') as typeof import('./facts.js')).resourceFacts().llm.routes as Routes; } catch { return (require('./defaults.js') as typeof import('./defaults.js')).DEFAULT_LLM.routes as Routes; }
};
const liveTierMap: TierMapLookup = (provider, tier) => {
  try {
    const m = (require('../../model-tier/llm-tier-map.js') as typeof import('../../model-tier/llm-tier-map.js')).LLM_TIER_MAP_BY_PROVIDER as unknown as Record<string, Record<string, { model: string } | undefined> | undefined>;
    return m[provider]?.[tier]?.model ?? null;
  } catch { return null; }
};
const payOfProvider = (provider: string): 'subscription' | 'credits' => (provider === 'openrouter' ? 'credits' : 'subscription');

/** Resolve one alias: hands.yaml models ⊕ roles.yaml aliases (route · tier · same_as). null = unknown. */
export function resolveAlias(p: RolesPackRaw, alias: string, o: { routes?: Routes; tierMap?: TierMapLookup } = {}, seen: readonly string[] = []): ResolvedModel | null {
  if (seen.includes(alias)) return null;
  const hm = isObj(p.hands.models) && isObj((p.hands.models as Obj)[alias]) ? (p.hands.models as Obj)[alias] as Obj : null;
  if (hm) return { alias, provider: String(hm.provider ?? '?'), model: String(hm.model ?? '?'), pays: payOfProvider(String(hm.provider ?? '')), runtime: null,
    ...(typeof hm.accounts === 'string' && hm.accounts !== hm.provider ? { payer: hm.accounts } : {}) };
  const a = isObj(p.roles) && isObj(p.roles.aliases) && isObj((p.roles.aliases as Obj)[alias]) ? (p.roles.aliases as Obj)[alias] as Obj : null;
  if (!a) return null;
  const runtime = typeof a.runtime === 'string' ? a.runtime : null;
  const pays = a.pays === 'credits' || a.pays === 'subscription' ? a.pays : null;
  if (typeof a.same_as === 'string') {
    const base = resolveAlias(p, a.same_as, o, [...seen, alias]);
    return base ? { ...base, alias, pays: pays ?? base.pays, runtime: runtime ?? base.runtime } : null;
  }
  if (typeof a.route === 'string') {
    const r = (o.routes ?? liveRoutes())[a.route];
    const channel = a.channel === 'acp' || acpRoute(r as { engine?: string }) ? 'acp' as const : null;
    return r ? { alias, provider: r.provider, model: r.model, pays: pays ?? (r.cost === 'subscription' ? 'subscription' : 'credits'), runtime, channel } : null;
  }
  if (typeof a.provider === 'string') {
    const model = typeof a.model === 'string' ? a.model : typeof a.tier === 'string' ? (o.tierMap ?? liveTierMap)(a.provider, a.tier) : null;
    return model ? { alias, provider: a.provider, model, pays: pays ?? payOfProvider(a.provider), runtime } : null;
  }
  return null;
}

export interface TierColumn { readonly order: readonly string[]; readonly mix: Readonly<Record<string, number>> | null; readonly fallback: readonly string[] }
export interface TierRow { readonly id: string; readonly grade: string; readonly voiceGrade: string | null; readonly columns: Readonly<Record<SubscriptionPhase, TierColumn | null>> }

const tiersObj = (p: RolesPackRaw): Obj => (isObj(p.roles) && isObj(p.roles.tiers) ? p.roles.tiers : {});
const routeOfStep = (s: unknown): { route: string; pay: string | null } | null => {
  if (typeof s === 'string') return s.startsWith('route:') ? { route: s.slice(6), pay: null } : null;
  if (isObj(s) && typeof s.route === 'string') return { route: s.route.replace(/^route:/, ''), pay: typeof s.pay === 'string' ? s.pay : null };
  return null;
};
/** A loop tier's column from uses.yaml loop-voice.grades.<g>: a subscription_only step only in the subscription column. */
function voiceColumn(p: RolesPackRaw, grade: string, phase: SubscriptionPhase): TierColumn | null {
  const lv = isObj(p.uses.uses) && isObj((p.uses.uses as Obj)['loop-voice']) ? (p.uses.uses as Obj)['loop-voice'] as Obj : {};
  const steps = isObj(lv.grades) && Array.isArray((lv.grades as Obj)[grade]) ? (lv.grades as Obj)[grade] as unknown[] : null;
  if (!steps) return null;
  const out: string[] = [];
  for (const s of steps) {
    const r = routeOfStep(s);
    if (!r) continue;
    if (r.pay === 'subscription_only' && phase !== 'subscription') continue;
    const id = r.pay === 'credits' ? `route:${r.route}@credits` : `route:${r.route}`;
    if (!out.includes(id)) out.push(id);
  }
  return out.length ? { order: out.slice(0, 1), mix: null, fallback: out.slice(1) } : null;
}
/** A ledger overlay stores a list as one comma-separated string (ops-values string type). YAML lists stay lists. */
const listOf = (v: unknown): string[] => {
  if (typeof v === 'string' && v.includes(',')) return v.split(',').map(s => s.trim()).filter(Boolean);
  return strs(v);
};
function columnOf(v: unknown): TierColumn | null {
  if (!isObj(v)) return null;
  const mix = isObj(v.mix) ? Object.fromEntries(Object.entries(v.mix).filter(([, w]) => typeof w === 'number').map(([k, w]) => [k, w as number])) : null;
  const order = listOf(v.order).length ? listOf(v.order) : mix ? Object.keys(mix) : [];
  return { order, mix, fallback: listOf(v.fallback) };
}
export function tierRows(p: RolesPackRaw): TierRow[] {
  return Object.entries(tiersObj(p)).map(([id, t]) => {
    const o = isObj(t) ? t : {};
    const vg = typeof o.voice_grade === 'string' ? o.voice_grade : null;
    const columns = Object.fromEntries(PHASES.map(ph => [ph, vg ? voiceColumn(p, vg, ph) : columnOf(o[ph])])) as Record<SubscriptionPhase, TierColumn | null>;
    return { id, grade: typeof o.grade === 'string' ? o.grade : id, voiceGrade: vg, columns };
  });
}

export interface RoleSelector { readonly address: readonly string[]; readonly kind: readonly string[]; readonly use: readonly string[] }
export interface RoleRow { readonly match: RoleSelector; readonly tier: string }
export function roleRows(p: RolesPackRaw): RoleRow[] {
  const rows = isObj(p.roles) && Array.isArray(p.roles.roles) ? p.roles.roles : [];
  return rows.filter(isObj).map(r => {
    const m = isObj(r.match) ? r.match : {};
    return { match: { address: strs(m.address), kind: strs(m.kind), use: strs(m.use) }, tier: typeof r.tier === 'string' ? r.tier : '' };
  });
}
export const exemptKinds = (p: RolesPackRaw): string[] => (isObj(p.roles) && isObj(p.roles.exempt) ? strs((p.roles.exempt as Obj).kinds) : []);

/** An actor to place: a liaison-map actor / a loop-agent address (with its kind when known) · or a use. */
export type RoleSubject = { readonly address: string; readonly kind?: string | null } | { readonly use: string };
const rowMatches = (r: RoleRow, s: RoleSubject): boolean => {
  if ('use' in s) return r.match.use.includes(s.use);
  const a = s.address.toUpperCase();
  if (r.match.address.length && !r.match.address.some(x => x.toUpperCase() === a)) return false;
  if (r.match.kind.length && !(s.kind && r.match.kind.includes(s.kind))) return false;
  return r.match.address.length > 0 || r.match.kind.length > 0;
};
/** Every tier whose rows match the subject (lint: exactly one) · the first matching row's tier wins. */
export function tiersFor(p: RolesPackRaw, s: RoleSubject): string[] { return [...new Set(roleRows(p).filter(r => rowMatches(r, s)).map(r => r.tier))]; }

export interface ModelFor {
  readonly subject: string;
  readonly tier: string;
  readonly grade: string;
  readonly phase: SubscriptionPhase;
  /** primary order (a mix = its weighted members) then fallback — each resolved (route:<id> steps resolve through the LLM routes). */
  readonly order: readonly ResolvedModel[];
  readonly mix: Readonly<Record<string, number>> | null;
  readonly fallback: readonly ResolvedModel[];
}
function resolveStep(p: RolesPackRaw, step: string, o: { routes?: Routes; tierMap?: TierMapLookup }): ResolvedModel | null {
  if (step.startsWith('route:')) {
    const [id, pay] = step.slice(6).split('@');
    const r = (o.routes ?? liveRoutes())[id ?? ''];
    return r ? { alias: step, provider: r.provider, model: r.model, pays: pay === 'credits' || r.cost !== 'subscription' ? 'credits' : 'subscription', runtime: null } : null;
  }
  return resolveAlias(p, step, o);
}
/** The subject's tier and its column in `phase` (null = no tier / no column). Pure over the pack (routes injectable).
 *  Public: GUARDIAN-LLM-SUPPLY and ACTOR-DESIRED-STATE-CONTROL read it. */
export function modelForIn(p: RolesPackRaw, subject: RoleSubject, phase: SubscriptionPhase, o: { routes?: Routes; tierMap?: TierMapLookup } = {}): ModelFor | null {
  const tier = roleRows(p).find(r => rowMatches(r, subject))?.tier;
  const row = tier ? tierRows(p).find(t => t.id === tier) : undefined;
  const col = row?.columns[phase];
  if (!row || !col) return null;
  const res = (xs: readonly string[]) => xs.map(x => resolveStep(p, x, o) ?? { alias: x, provider: '?', model: '?', pays: 'subscription' as const, runtime: null });
  return { subject: 'use' in subject ? `use:${subject.use}` : subject.address, tier: row.id, grade: row.grade, phase, order: res(col.order), mix: col.mix, fallback: res(col.fallback) };
}

/** `modelFor(actor, phase)` on the live pack — actor = a liaison / loop-agent address or `use:<hand-hard|…|review|author>`;
 *  phase omitted = the live phase. null = no pack / no tier. */
export function modelFor(actor: string, phase?: SubscriptionPhase): ModelFor | null {
  try {
    const raw = loadLlmPack().raw;
    if (!raw?.roles) return null;
    const ph = phase ?? currentSubscriptionPhase(raw).phase;
    const subject: RoleSubject = actor.startsWith('use:') ? { use: actor.slice(4) } : { address: actor };
    return modelForIn(raw, subject, ph);
  } catch { return null; }
}

// ── derivations (llm-pack.ts views) ──────────────────────────────────────────────────────────────────────────────────

const useTier = (p: RolesPackRaw, use: RoleUse, phase: SubscriptionPhase): TierColumn | null => {
  const tier = roleRows(p).find(r => r.match.use.includes(use))?.tier;
  return tier ? tierRows(p).find(t => t.id === tier)?.columns[phase] ?? null : null;
};
/** hands.yaml tiers (the eln hand-tab model order) for `phase`: each hand tier's order ⊕ fallback, kept to hands.yaml models. */
export function derivedHandTiers(p: RolesPackRaw, phase: SubscriptionPhase): Record<string, string[]> | null {
  if (!p.roles) return null;
  const models = isObj(p.hands.models) ? p.hands.models : {};
  const out: Record<string, string[]> = {};
  for (const t of ['hard', 'medium', 'easy'] as const) {
    const col = useTier(p, `hand-${t}`, phase);
    if (!col) continue;
    out[t] = [...new Set([...col.order, ...col.fallback])].filter(id => isObj(models[id]));
  }
  return out;
}
/** LLM-POLICY-PHASE-HAND-ORDER: implement walk order (subscription-headroom ↔ credits-by-balance) for `phase` from uses.yaml. */
export function derivedImplementFallback(p: RolesPackRaw, phase: SubscriptionPhase): string[] | null {
  const uses = isObj(p.uses.uses) ? p.uses.uses : null;
  const impl = uses && isObj(uses.implement) ? uses.implement : null;
  const byPhase = impl && isObj(impl.fallback_by_phase) ? impl.fallback_by_phase : null;
  if (!byPhase) return null;
  const list = byPhase[phase];
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : null;
}
/** uses.yaml review mix ⊕ fallback for `phase` (members of the mix · or a single order member at 100). */
export function derivedReview(p: RolesPackRaw, phase: SubscriptionPhase): { mix: Record<string, number>; fallback: string[] } | null {
  if (!p.roles) return null;
  const col = useTier(p, 'review', phase);
  if (!col) return null;
  const mix: Record<string, number> = col.mix ? { ...col.mix } : Object.fromEntries(col.order.slice(0, 1).map(x => [x, 100]));
  return { mix, fallback: [...col.fallback] };
}
/** The author use for `phase` (roles.yaml author tier): a codex model first → primary codex pinned to it · else primary acp. */
export function derivedAuthor(p: RolesPackRaw, phase: SubscriptionPhase, o: { routes?: Routes; tierMap?: TierMapLookup } = {}): { primary: 'codex' | 'acp'; codexModel: string | null } | null {
  if (!p.roles) return null;
  const first = modelForIn(p, { use: 'author' }, phase, o)?.order[0];
  if (!first) return null;
  return first.provider === 'openai-codex' && first.channel !== 'acp' ? { primary: 'codex', codexModel: first.model } : { primary: 'acp', codexModel: null };
}

/** uses.yaml loop-voice agents: every address row of a voice tier → its grade (keys = the address and the agent id, lower case). */
export function derivedVoiceAgents(p: RolesPackRaw, registry: readonly LoopAgentEntry[] = []): Record<string, string> | null {
  if (!p.roles) return null;
  const grades = new Map(tierRows(p).filter(t => t.voiceGrade).map(t => [t.id, t.voiceGrade!]));
  const out: Record<string, string> = {};
  for (const r of roleRows(p)) {
    const g = grades.get(r.tier);
    if (!g) continue;
    for (const a of r.match.address) {
      if (!(a.toLowerCase() in out)) out[a.toLowerCase()] = g;
      for (const e of registry) if (e.address.toUpperCase() === a.toUpperCase() && !(e.id.toLowerCase() in out)) out[e.id.toLowerCase()] = g;
    }
  }
  return out;
}

// ── the actor registry (liaison map ⊕ loop agents) ─────────────────────────────────────────────────────────────────

export interface LoopAgentEntry { readonly id: string; readonly address: string }
const REPO = resolve(import.meta.dir, '../../..');
let regCache: { at: number; v: LoopAgentEntry[] } | null = null;
/** graphs/loop-agents/<dir>/agent.yaml identity (a dir with RETIRED.yaml is skipped). Cached 60 s. Never throws. */
export function loopAgentRegistry(root = join(REPO, 'graphs', 'loop-agents')): LoopAgentEntry[] {
  if (regCache && Date.now() - regCache.at < 60_000 && root === join(REPO, 'graphs', 'loop-agents')) return regCache.v;
  const out: LoopAgentEntry[] = [];
  try {
    for (const d of readdirSync(root)) {
      const f = join(root, d, 'agent.yaml');
      if (existsSync(join(root, d, 'RETIRED.yaml')) || !existsSync(f)) continue;
      try {
        const y = parse(readFileSync(f, 'utf8')) as Obj;
        const id = isObj(y.identity) ? y.identity : {};
        if (typeof id.address === 'string') out.push({ id: typeof id.id === 'string' ? id.id : d, address: id.address });
      } catch { /* lint of the agent card is elsewhere */ }
    }
  } catch { /* no registry */ }
  if (root === join(REPO, 'graphs', 'loop-agents')) regCache = { at: Date.now(), v: out };
  return out;
}
/** Every actor to place: liaison-map actors (with kind) ⊕ loop-agent addresses not in the map (kind loop). */
export function liveRoleActors(): { address: string; kind: string | null }[] {
  const out = new Map<string, { address: string; kind: string | null }>();
  try {
    const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    for (const a of loadLiaisonMap()?.actors.values() ?? []) out.set(a.address.toUpperCase(), { address: a.address, kind: a.kind });
  } catch { /* lint says the map is missing */ }
  for (const e of loopAgentRegistry()) if (!out.has(e.address.toUpperCase())) out.set(e.address.toUpperCase(), { address: e.address, kind: 'loop' });
  return [...out.values()];
}

// ── lint ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RolesLintInput {
  readonly actors?: readonly { address: string; kind: string | null }[];
  readonly routes?: Routes;
  readonly tierMap?: TierMapLookup;
}
/** Every problem of roles.yaml (empty = clean). `forbid` = uses.yaml forbid tokens (GLM never a reviewer / author). */
export function lintRoles(p: RolesPackRaw, input: RolesLintInput = {}): string[] {
  const out: string[] = [];
  const at = (key: string, msg: string) => out.push(`roles.yaml ${key}: ${msg}`);
  if (!p.roles) return ['roles.yaml: missing — the role → grade → model table (ROLE-MODEL-TIERS-MIX)'];
  const r = p.roles;
  const o = { ...(input.routes ? { routes: input.routes } : {}), ...(input.tierMap ? { tierMap: input.tierMap } : {}) };
  // phase
  const ph = isObj(r.phase) ? r.phase : null;
  if (!ph) at('phase', 'missing (provider · full_at · sample_max_age_min · min_hold_min · default)');
  else {
    if (typeof ph.full_at !== 'string' || !(LEVEL_ORDER as readonly string[]).includes(ph.full_at)) at('phase.full_at', `one of ${LEVEL_ORDER.join(' | ')}`);
    for (const k of ['sample_max_age_min', 'min_hold_min']) if (typeof ph[k] !== 'number' || (ph[k] as number) < 0) at(`phase.${k}`, 'a non-negative number of minutes');
    if (!isPhase(ph.default)) at('phase.default', PHASES.join(' | '));
  }
  // aliases: never shadow a hands.yaml model · each resolves
  const handModels = isObj(p.hands.models) ? p.hands.models : {};
  for (const a of Object.keys(isObj(r.aliases) ? r.aliases : {})) {
    if (a in handModels) at(`aliases.${a}`, 'also a hands.yaml model — one alias table (define it once)');
    else if (!resolveAlias(p, a, o)) at(`aliases.${a}`, 'does not resolve (route · provider+model|tier · same_as)');
  }
  // tiers: both phase columns · every step resolves · mix sums to 100 over the order
  const forbid = strs(p.uses.forbid).map(f => f.toLowerCase());
  const tiers = tierRows(p);
  if (!tiers.length) at('tiers', 'at least one tier');
  for (const t of tiers) {
    for (const phase of PHASES) {
      const c = t.columns[phase];
      const key = `tiers.${t.id}.${phase}`;
      if (!c || !c.order.length) { at(key, t.voiceGrade ? `no column from uses.yaml loop-voice.grades.${t.voiceGrade}` : 'missing — every tier defines both phases (order · mix · fallback)'); continue; }
      for (const s of [...c.order, ...c.fallback]) {
        const m = resolveStep(p, s, o);
        if (!m) { at(key, `step ${s} does not resolve (hands.yaml models · roles.yaml aliases · route:<id>)`); continue; }
        // no codex subscription in the no-subscription column (by definition there is none — credits only)
        if (phase === 'no-subscription' && m.provider.replace(/^codex$/, 'openai-codex') === 'openai-codex' && m.pays === 'subscription') at(key, `step ${s} runs on the codex subscription — the no-subscription column names codex only on credits`);
      }
      if (c.mix) {
        const sum = Object.values(c.mix).reduce((a, w) => a + w, 0);
        if (sum !== 100) at(`${key}.mix`, `weights must sum to 100 (got ${sum})`);
        for (const k of Object.keys(c.mix)) if (!c.order.includes(k)) at(`${key}.mix`, `${k} is not in the order`);
      }
    }
  }
  // roles: every row names a known tier · every use has a row · every actor exactly one tier
  const tierIds = new Set(tiers.map(t => t.id));
  for (const [i, row] of roleRows(p).entries()) {
    if (!tierIds.has(row.tier)) at(`roles[${i}].tier`, `unknown tier ${row.tier || '(none)'}`);
    for (const u of row.match.use) if (!(ROLE_USES as readonly string[]).includes(u)) at(`roles[${i}].match.use`, `unknown use ${u} (${ROLE_USES.join(' · ')})`);
    if (!row.match.address.length && !row.match.kind.length && !row.match.use.length) at(`roles[${i}].match`, 'an address · kind or use');
  }
  for (const u of ROLE_USES) {
    const ts = tiersFor(p, { use: u });
    if (ts.length !== 1) at('roles', `use ${u} ${ts.length ? `in ${ts.length} tiers (${ts.join(' · ')})` : 'has no tier'} — exactly one`);
  }
  const exempt = exemptKinds(p);
  for (const a of input.actors ?? []) {
    if (a.kind && exempt.includes(a.kind)) continue;
    const ts = tiersFor(p, a);
    if (ts.length !== 1) at('roles', `actor ${a.address} ${ts.length ? `in ${ts.length} tiers (${ts.join(' · ')})` : 'has no tier'} — exactly one`);
  }
  // GLM never reviews or authors (CEO 11-01) — the review / author tiers in both phases
  for (const u of ['review', 'author'] as const) {
    for (const phase of PHASES) {
      const m = modelForIn(p, { use: u }, phase, o);
      for (const x of [...(m?.order ?? []), ...(m?.fallback ?? [])]) {
        if (forbid.some(f => `${x.alias} ${x.provider} ${x.model}`.toLowerCase().includes(f))) at(`tiers.${m!.tier}.${phase}`, `GLM is never ${u === 'review' ? 'a reviewer' : 'an author'} (CEO 11-01) — ${x.alias}`);
      }
    }
  }
  // the review tier's members are reviewers (kit/review-mix)
  const reviewers = new Set(['terra', 'claude-acp', 'gemini-acp', 'agy-claude', 'grok']);
  for (const phase of PHASES) {
    const d = derivedReview(p, phase);
    for (const k of [...Object.keys(d?.mix ?? {}), ...(d?.fallback ?? [])]) if (!reviewers.has(k)) at(`tiers (review).${phase}`, `${k} is not a reviewer (${[...reviewers].join(' · ')})`);
  }
  // Apex permits fallbacks; the legacy top tier remains strictly pinned to sol in both phases (tiers.top · ledger key #48112).
  const opSub = modelForIn(p, { address: 'OP', kind: 'seat' }, 'subscription', o);
  if (opSub?.tier !== 'brain-apex') {
    for (const phase of PHASES) {
      const m = modelForIn(p, { address: 'OP', kind: 'seat' }, phase, o);
      const all = [...(m?.order ?? []), ...(m?.fallback ?? [])];
      if (!all.length || all.some(x => x.provider !== 'openai-codex' || !/\bsol\b/i.test(x.model.replace(/[-.]/g, ' ')))) at(`roles (OP).${phase}`, `eln OP is fixed to codex sol (CEO 12-01 18:1x) — got ${all.map(x => `${x.alias}=${x.model}`).join(' · ') || 'nothing'}`);
    }
  } else {
    // BRAIN-APEX-DROP-SOL (대표 12-19 07:3x «sol 토큰 사용량이 너무 커서 terra 로»): the apex grade's engine is a policy value
    // (uses.yaml loop-voice.grades.apex) — the lint keeps only the shape: it opens on a codex subscription route.
    const op = opSub?.order[0];
    if (!op || !['codex', 'openai-codex'].includes(op.provider)) at('roles (OP).subscription', `eln OP must start with a codex subscription route (the apex grade) — got ${op ? `${op.alias}=${op.model}` : 'nothing'}`);
  }
  // the author (CEO 12-01 18:3x «저작은 codex 가 있으면 sol 로, 없으면 acp claude opus 로 · acp 채널»): subscription column first =
  // codex sol · no-subscription column = Claude opus over the ACP channel only
  const auSub = modelForIn(p, { use: 'author' }, 'subscription', o)?.order[0];
  if (!auSub || auSub.provider !== 'openai-codex' || !/\bsol\b/i.test(auSub.model.replace(/[-.]/g, ' '))) at('tiers (author).subscription', `the author runs codex sol while codex is there (CEO 12-01 18:3x) — got ${auSub ? `${auSub.alias}=${auSub.model}` : 'nothing'}`);
  const auNo = modelForIn(p, { use: 'author' }, 'no-subscription', o);
  for (const x of [...(auNo?.order ?? []), ...(auNo?.fallback ?? [])]) {
    if (x.channel !== 'acp' || x.provider !== 'claude' || x.model !== 'opus') at('tiers (author).no-subscription', `the author runs Claude opus over ACP without codex (CEO 12-01 18:3x) — got ${x.alias}=${x.provider}/${x.model}${x.channel === 'acp' ? ' (acp)' : ''}`);
  }
  if (!auNo?.order.length) at('tiers (author).no-subscription', 'the author runs Claude opus over ACP without codex (CEO 12-01 18:3x) — got nothing');
  // the author tier's ACP model is the author use's first ACP step (uses.yaml author keeps its chain)
  const au = isObj(p.uses.uses) && isObj((p.uses.uses as Obj).author) ? (p.uses.uses as Obj).author as Obj : {};
  const first = Array.isArray(au.fallback) && isObj(au.fallback[0]) ? au.fallback[0] as Obj : null;
  const am = modelForIn(p, { use: 'author' }, 'no-subscription', o)?.order[0];
  if (first && am && (String(first.model) !== am.model || (first.acp_backend === 'claude') !== (am.provider === 'claude'))) at('tiers (author)', `first model ${am.alias}=${am.model} differs from uses.yaml author.fallback[0] ${String(first.acp_backend)}/${String(first.model)}`);
  // one place: the derived rows are not also written in hands.yaml / uses.yaml
  if (p.hands.tiers !== undefined) out.push('hands.yaml tiers: derived from roles.yaml (hand-hard · hand-medium · hand-easy) — delete it here');
  const rv = isObj(p.uses.uses) && isObj((p.uses.uses as Obj).review) ? (p.uses.uses as Obj).review as Obj : {};
  if (rv.mix !== undefined || rv.fallback !== undefined) out.push('uses.yaml uses.review.mix/fallback: derived from roles.yaml (review tier) — delete them here');
  const lv = isObj(p.uses.uses) && isObj((p.uses.uses as Obj)['loop-voice']) ? (p.uses.uses as Obj)['loop-voice'] as Obj : {};
  if (lv.agents !== undefined) out.push('uses.yaml uses.loop-voice.agents: derived from roles.yaml (voice tiers) — delete it here');
  return out;
}

// ── show ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const fmtCol = (m: ModelFor | null): string => {
  if (!m) return '-';
  const name = (x: ResolvedModel) => `${x.alias.replace(/^route:/, '')}${x.alias.startsWith('route:') ? '' : ''}`;
  const head = m.mix ? m.order.map(x => `${name(x)} ${m.mix![x.alias] ?? 0}`).join(' : ') : m.order.map(name).join(' → ');
  return m.fallback.length ? `${head} ⇢ ${m.fallback.map(name).join(' → ')}` : head;
};
/** The role table (`eln llm policy show`): role → tier (grade) → the model now · the other phase. English (product text). */
export function roleShowLines(p: RolesPackRaw, i: { phase: PhaseNow | null; actors: readonly { address: string; kind: string | null }[]; routes?: Routes }): string[] {
  if (!p.roles) return ['roles: no roles.yaml — the hand tiers and the review mix are read as written'];
  const phase = i.phase?.phase ?? phasePolicyOf(p).default;
  const other: SubscriptionPhase = phase === 'subscription' ? 'no-subscription' : 'subscription';
  const L: string[] = [];
  L.push(`roles: phase ${phase}${i.phase ? ` since ${i.phase.since} (${i.phase.why})` : ' (policy default — no live phase)'}`);
  const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s.padEnd(n));
  L.push(`  ${pad('role', 30)}${pad('tier (grade)', 22)}${pad(`now · ${phase}`, 56)}${other}`);
  const o = i.routes ? { routes: i.routes } : {};
  const exempt = exemptKinds(p);
  const byTier = new Map<string, string[]>();
  for (const a of i.actors) {
    if (a.kind && exempt.includes(a.kind)) continue;
    const t = tiersFor(p, a)[0] ?? '(none)';
    byTier.set(t, [...(byTier.get(t) ?? []), a.address]);
  }
  for (const u of ROLE_USES) { const t = tiersFor(p, { use: u })[0] ?? '(none)'; byTier.set(t, [...(byTier.get(t) ?? []), `use:${u}`]); }
  for (const t of [...tierRows(p).map(x => x.id), '(none)']) {
    const who = byTier.get(t);
    if (!who?.length) continue;
    const row = tierRows(p).find(x => x.id === t);
    const subj: RoleSubject = who[0]!.startsWith('use:') ? { use: who[0]!.slice(4) } : { address: who[0]!, kind: i.actors.find(a => a.address === who[0])?.kind ?? null };
    const label = `${t}${row ? ` (${row.grade}${row.voiceGrade ? ` · voice ${row.voiceGrade}` : ''})` : ''}`;
    L.push(`  ${pad(who.join(' '), 30)}${pad(label, 22)}${pad(fmtCol(modelForIn(p, subj, phase, o)), 56)}${fmtCol(modelForIn(p, subj, other, o))}`);
  }
  return L;
}
