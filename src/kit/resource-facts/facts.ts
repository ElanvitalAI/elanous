// RESOURCE-FACTS resolver — world registry (lease ledger) ⊕ policy file ⊕ code defaults, cached for a short TTL.
// Never throws: a missing/corrupt ledger or policy file falls through to the next layer with a warning (logs.db).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { debug } from '../../debug/log.js';
import { refuseProductionLedgerWriteInTest } from '../../harness/ledger-write-guard.js';
import { activeReservations, liveAvailabilityPolicy, liveReservations, type HostReservation } from './availability.js';
import { llmPackView } from './llm-pack.js';
import { readinessRowOf } from '../host-readiness/index.js';
import { isBodyRoom } from '../fleet-conductor/body-room.js';
import { DEFAULT_ACCOUNT_NAMES, DEFAULT_CAPS, DEFAULT_EXPIRIES, DEFAULT_HOSTS, DEFAULT_RETRY_HOSTS, DEFAULT_REVIEW, DEFAULT_LLM, DEFAULT_WARM_POOL_QUOTAS } from './defaults.js';
import { KNOB, knobOf } from './cap-knobs.js';
import { billingTier } from './spot-fact.js';
import { effectiveTags, holdsItself, registryHealthOf, tryHostTagSchema, REGISTRY_STATES, type RegistryState } from './host-tags.js';
import { HOST_HEALTH, HOST_ROLES, type Caps, type FactSource, type HostFact, type HostHealth, type HostRole, type LlmAccountFact, type LlmRouteFact, type LlmRouting, type LlmUseFact, type PolicyFile, type ResourceFacts, type ReviewPolicy } from './types.js';

export const FACTS_TTL_MS = 30_000;

/** `<state>/resource-facts/policy.json` — OP · RES · guardian edit it (env RESOURCE_FACTS_POLICY overrides the path). */
export function policyPath(): string {
  return process.env.RESOURCE_FACTS_POLICY?.trim() || join(elanousStateRoot(), 'resource-facts', 'policy.json');
}

/**
 * TEST-RUN-DESK-ZERO-RUN (OP 12-15 04:5x): the note prefix that marks a guardian spot row in the policy file's `hosts` map
 * (spot-workers.ts registerSpotRow writes it · retag / retire touch only such rows). Its `tags` are the guardian's own declaration
 * for its own fleet — onboard.register_tags ⊕ billing (graphs/policies/guardian-spot-workers.yaml), kept equal to the YAML by
 * syncSpotRowTags every watch tick. «Ledger over policy» replaced them with the registry row's tags, and that row carries `tags: []`
 * (or only cloud tags) after the onboard «set ready» write: 10 ready spots read without capability:userns · 101 sim-scene ⊕
 * e4-evidence jobs capability-waited 77 min with test-run room 26 (12-13 17:05 the same, closed by a hand tag proposal). A guardian
 * spot row's tags are now unioned with the registry row's; a person's policy row keeps the old order (the registry row wins).
 */
export const GUARDIAN_SPOT_NOTE = 'guardian-spot';
const isGuardianSpotRow = (p: unknown): boolean => {
  const note = (p as Record<string, unknown> | null)?.note;
  return typeof note === 'string' && note.startsWith(GUARDIAN_SPOT_NOTE);
};

/** Minimal view of a folded world actor (world-registry.ts WorldActor) — only what facts need. */
export interface ActorLike {
  readonly id: string;
  readonly kind: string;
  readonly host: string | null;
  readonly declaredState: string;
  readonly state: string;
  readonly reason: string | null;
  readonly createdAt?: string;
  readonly meta: Record<string, unknown>;
}

export interface ResolveInput {
  /** Folded world actors, or null when the ledger could not be read. */
  readonly actors: readonly ActorLike[] | null;
  /** `null` closes the synthetic world: code-default hosts are not seeded. Omit it for the live resolver. */
  readonly ledger?: unknown;
  /** Parsed policy file, or null when absent/invalid. */
  readonly policy: PolicyFile | null;
  readonly warnings?: readonly string[];
  readonly now?: Date;
  /** CLOUD-HQ-FORMAL: the HQ host (src/hq/declaration.ts — lease holder ⊕ federation.yaml hq.authorityLocation). It is marked
   *  `hq` (never heavy work) whatever the defaults say; undefined/null = no HQ known (only an explicit `hq` row marks one). */
  readonly hqHost?: string | null;
  /** The tag schema (graphs/policies/host-registry.yaml) · undefined = read it live · null = none (legacy roles only). */
  readonly tagSchema?: import('./host-tags.js').HostTagSchema | null;
  /** RESERVED-HOST (M4 R1): host-availability.yaml reservation rows · active ones (at `now`) make the host «reserved». */
  readonly reservations?: readonly HostReservation[];
}

/** World-row meta keys only GUARDIAN writes (host-registry.yaml guardian_only_fields · src/resource-ledger/host-registry.ts). */
export const GUARDIAN_META_KEYS = ['lastHeartbeatAt', 'lastHeartbeatSource', 'lastSanitizeAt', 'restoreEta', 'sanitizeVerdict', 'goldenImage', 'capacity', 'poolLoans'] as const;

/** The row is reserved, and the low disk is the only reason it gives. A window someone else opened wins. */
const reservedForDisk = (m: Readonly<Record<string, unknown>>): boolean => {
  const w = m.maintenance as { phase?: unknown; by?: unknown; note?: unknown } | null | undefined;
  return m.health === 'reserved' && (w ? w.phase === 'maintenance' && w.by === 'homeostasis' && /^homeostasis:disk/u.test(String(w.note)) : isObj(m.diskHold));
};
const isRole = (v: unknown): v is HostRole => typeof v === 'string' && (HOST_ROLES as readonly string[]).includes(v);
const isHealth = (v: unknown): v is HostHealth => typeof v === 'string' && (HOST_HEALTH as readonly string[]).includes(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strList = (v: unknown): string[] | null => (Array.isArray(v) && v.every(x => typeof x === 'string') ? v as string[] : null);

/** Exclusion strength: the stronger state of two layers wins. */
const HEALTH_RANK: Readonly<Record<HostHealth, number>> = { unknown: 0, healthy: 1, reserved: 2, unhealthy: 3 };

/** Caps ending in `Percent` are 0..100; every other cap is a share 0..1 (exclusive of 0). */
export function capInRange(key: string, v: unknown): v is number {
  const n = num(v);
  if (n === null) return false;
  return /Percent$/u.test(key) ? n >= 0 && n <= 100 : n > 0 && n <= 1;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Pure: drop the malformed parts of a policy file (one bad entry never discards the rest — nor the ledger). */
export function sanitizePolicy(raw: PolicyFile | null, warnings: string[]): PolicyFile {
  if (!raw) return {};
  const out: Record<string, unknown> = {};
  if (raw.hosts !== undefined) {
    if (!isObj(raw.hosts)) warnings.push('policy hosts is not an object — ignored');
    else {
      const hosts: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw.hosts)) { if (isObj(v)) hosts[k] = v; else warnings.push(`policy hosts.${k} is not an object — ignored`); }
      out.hosts = hosts;
    }
  }
  for (const key of ['accountNames', 'review', 'llm', 'caps', 'expiries', 'creditAccounts', 'warmPoolQuotas'] as const) {
    const v = (raw as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (isObj(v)) out[key] = v; else warnings.push(`policy ${key} is not an object — ignored`);
  }
  if (raw.retryHosts !== undefined) out.retryHosts = raw.retryHosts;
  return out as PolicyFile;
}

type MutableHost = { -readonly [K in keyof HostFact]: HostFact[K] };

// The guardian lease writes host or vm rows. Registry ownership does not determine measurement time.
function loadMaxAgeMs(): number {
  const freshness = liveAvailabilityPolicy().freshness;
  return freshness ? freshness.maxAgeMin * 60_000 : -1; // no valid freshness policy → unmeasured
}

function mergeLoad(row: MutableHost, actor: ActorLike, now: number, maxAge: number): void {
  const load = num(actor.meta.load1);
  if (load === null) return;
  const stamp = actor.meta.loadAt ?? actor.meta.factsAt;
  const at = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
  // A reading newer than the reader's clock is the newest one; further ahead than its own lifetime it is a wrong clock.
  const invalid = !Number.isFinite(at) || at - now > Math.max(0, maxAge) || load < 0;
  if (invalid || now - at > maxAge) {
    const reason = invalid ? 'invalid-source' : 'stale-source';
    row.loadIssues = [...(row.loadIssues ?? []), `${reason} ${actor.id}`];
    row.load1 ??= null;
    return;
  }
  const previous = row.loadAt ? Date.parse(row.loadAt) : -Infinity;
  // Same instant, conflicting readings → use the more conservative load.
  if (at > previous || (at === previous && load > (row.load1 ?? -Infinity))) {
    row.load1 = load;
    row.cpuUsed = num(actor.meta.cpuUsed);
    row.loadAt = new Date(at).toISOString();
  }
}

/** Pure: the three layers → facts. */
export function resolveFacts(input: ResolveInput): ResourceFacts {
  const now = input.now ?? new Date();
  const maxAge = loadMaxAgeMs();
  const warnings = [...(input.warnings ?? [])];
  const sources = new Set<FactSource>();
  const defaultsUsed: string[] = [];
  const pol = sanitizePolicy(input.policy, warnings);

  // ── hosts ──
  const hosts = new Map<string, MutableHost>();
  const polHosts = pol.hosts ?? {};
  const ledgerHosts = (input.actors ?? []).filter(a => a.kind === 'host' || a.kind === 'vm');
  const regHealth = new Map<string, string>();
  const haveOwned = Object.keys(polHosts).length > 0 || ledgerHosts.some(a => Array.isArray(a.meta.roles));
  // An explicit empty ledger is a closed synthetic world. Null means the live ledger was unreadable.
  if (!haveOwned) defaultsUsed.push('hosts');
  if (input.ledger !== null) for (const d of DEFAULT_HOSTS) {
    // Defaults seed every known host; a host owned by policy/ledger overwrites the fields it states.
    hosts.set(d.host, { ...d, ncpu: d.ncpu ?? null, note: null, source: 'default' });
  }
  const policyHealth = new Map<string, { health: HostHealth; note: string | null }>();
  // HOSTS-FROM-REGISTRY-TAGS: declared tags · lifecycle state · registry health · GUARDIAN-only fields, per host (ledger over policy).
  const declaredTags = new Map<string, string[]>();
  // TEST-RUN-DESK-ZERO-RUN: a guardian spot row's policy tags — unioned with its registry row's below (never replaced by them).
  const spotTags = new Map<string, string[]>();
  const regState = new Map<string, RegistryState>();
  const guardianFields = new Map<string, Record<string, unknown>>();
  const isState = (v: unknown): v is RegistryState => typeof v === 'string' && (REGISTRY_STATES as readonly string[]).includes(v);
  for (const [name, p] of Object.entries(polHosts)) {
    const t = strList((p as Record<string, unknown>).tags); if (t) declaredTags.set(name, t);
    if (t && isGuardianSpotRow(p)) spotTags.set(name, t);
    const st = (p as Record<string, unknown>).state; if (isState(st)) regState.set(name, st);
    const rh = (p as Record<string, unknown>).registryHealth; if (typeof rh === 'string' && rh) regHealth.set(name, rh);
    if (isHealth(p.health)) policyHealth.set(name, { health: p.health, note: typeof p.note === 'string' ? p.note : null });
    const prev = hosts.get(name) ?? { host: name, roles: [], paid: false, paidApproved: false, hq: false, health: 'unknown' as HostHealth, priority: 50, ncpu: null, note: null, source: 'policy' as FactSource };
    const roles = strList(p.roles)?.filter(isRole);
    hosts.set(name, {
      ...prev,
      ...(roles ? { roles } : {}),
      ...(typeof p.paid === 'boolean' ? { paid: p.paid } : {}),
      ...(typeof p.paidApproved === 'boolean' ? { paidApproved: p.paidApproved } : {}),
      ...(typeof p.hq === 'boolean' ? { hq: p.hq } : {}),
      ...(isHealth(p.health) ? { health: p.health } : {}),
      ...(num(p.priority) !== null ? { priority: num(p.priority)! } : {}),
      ...(num(p.ncpu) !== null ? { ncpu: num(p.ncpu) } : {}),
      ...(typeof p.note === 'string' ? { note: p.note } : {}),
      ...(typeof p.preemptible === 'boolean' ? { preemptible: p.preemptible } : {}),
      ...(isGuardianSpotRow(p) && p.spotProfile ? { spotProfile: p.spotProfile } : {}),
      source: 'policy',
    });
    sources.add('policy');
  }
  // GUARDIAN-SPOT-TAILNET-JOIN (12-09 P0): one machine can own two actors — `vm:<h>` (the onboard door's add) and `host:<h>` (the
  // lease pulse's facts). The registry row is the actor host-registry.ts hostRowOf picks (the `host:` one when both exist) — every
  // retire / restore lands there. Reading registry fields from the other actor too let a stale `vm:` «active · ready» override a
  // retire: 68 dead spot rows stayed in `hosts`, the homeostasis kit probed them all (FED-AUDITOR «reach new signs 41 hosts»).
  const vmBilling = new Map<string, string>();
  const rowActor = new Map<string, (typeof ledgerHosts)[number]>();
  for (const a of ledgerHosts) {
    const name = a.host ?? a.id.replace(/^(host|vm):/u, '');
    if (name && (!rowActor.has(name) || (a.kind === 'host' && rowActor.get(name)!.kind !== 'host'))) rowActor.set(name, a);
  }
  // Report an explicit policy role list against the registry owner, once per host.
  for (const [name, a] of rowActor) {
    const policyRoles = strList(polHosts[name]?.roles)?.filter(isRole);
    if (!policyRoles) continue;
    const explicitRoles = strList(a.meta.roles);
    const roleTags = (strList(a.meta.tags) ?? []).filter(t => t.startsWith('role:'));
    const tagRoles = roleTags.map(t => t.slice(5)).filter(isRole);
    if (!explicitRoles && roleTags.length === 0) continue;
    const ledgerRoles = [...new Set([...(explicitRoles ?? []).filter(isRole), ...tagRoles])].sort();
    const fileRoles = [...new Set(policyRoles)].sort();
    if (JSON.stringify(ledgerRoles) !== JSON.stringify(fileRoles)) {
      warnings.push(`host roles disagree for ${name}: ledger=${JSON.stringify(ledgerRoles)} policy=${JSON.stringify(fileRoles)}`);
    }
  }
  for (const a of ledgerHosts) {
    const name = a.host ?? a.id.replace(/^(host|vm):/u, '');
    if (!name) continue;
    const prev = hosts.get(name) ?? { host: name, roles: [], paid: a.kind === 'vm', paidApproved: false, hq: false, health: 'unknown' as HostHealth, priority: 50, ncpu: null, note: null, source: 'ledger' as FactSource };
    mergeLoad(prev, a, now.getTime(), maxAge);
    const m = a.meta;
    // A VM can have a separate host actor holding readiness. Keep its billing even when that actor owns tags.
    if (a.kind === 'vm') {
      const value = m.billing ?? m.market;
      const tag = value === 'on-demand' ? 'billing:ondemand' : typeof value === 'string' ? 'billing:' + value : '';
      const billing = billingTier([tag]) ? tag : strList(m.tags)?.find(t => billingTier([t]));
      if (billing) vmBilling.set(name, billing);
    }
    // Registry roles belong to the same selected actor as registry tags and lifecycle state.
    const roles = rowActor.get(name) === a
      ? (strList(m.roles)?.filter(isRole) ?? ((strList(m.tags) ?? []).some(t => t.startsWith('role:')) ? [] : undefined))
      : undefined;
    const readiness = readinessRowOf(m.readiness);
    if (readiness && rowActor.get(name) !== a) warnings.push(`ignored readiness on ${a.id} · owner ${rowActor.get(name)?.id}`);
    if (rowActor.get(name) === a) {
      { const t = strList(m.tags); if (t) declaredTags.set(name, [...new Set([...t, ...(spotTags.get(name) ?? []).filter(tag => !m.capability || !tag.startsWith('capability:'))])]); }
      if (isState(m.registryState)) regState.set(name, m.registryState);
      if (typeof m.registryHealth === 'string' && m.registryHealth) regHealth.set(name, m.registryHealth);
    }
    const g: Record<string, unknown> = {};
    for (const k of GUARDIAN_META_KEYS) if (m[k] !== undefined) g[k] = m[k];
    if (Object.keys(g).length) guardianFields.set(name, g);
    let health: HostHealth = isHealth(m.health) ? m.health : prev.health;
    let note = typeof m.healthNote === 'string' ? m.healthNote : prev.note;
    // An exclusion stated by either layer holds: a policy reservation is not lifted by a ledger «healthy» (and vice versa).
    const pol = policyHealth.get(name);
    if (pol && HEALTH_RANK[pol.health] > HEALTH_RANK[health]) { health = pol.health; note = pol.note ?? note; }
    // An owner declaring the host off takes it out of routing — no code change (the CEO's «disappear from every caller»).
    if (a.declaredState === 'off') { health = 'unhealthy'; note = a.reason ?? 'declared off in the world registry'; }
    hosts.set(name, {
      ...prev,
      ...(roles ? { roles } : {}),
      ...(typeof m.paid === 'boolean' ? { paid: m.paid } : {}),
      ...(typeof m.paidApproved === 'boolean' ? { paidApproved: m.paidApproved } : {}),
      ...(typeof m.hq === 'boolean' ? { hq: m.hq } : {}),
      ...(num(m.priority) !== null ? { priority: num(m.priority)! } : {}),
      ...(num(m.ncpu) !== null ? { ncpu: num(m.ncpu) } : {}),
      // The guardian's diskFreeMb is the work-directory disk; root is a separate readiness reading.
      ...(num(m.diskFreeMb) !== null ? { diskFreeMb: num(m.diskFreeMb) } : {}),
      ...(isObj(m.roomHold) && Array.isArray(m.roomHold.stops) && typeof m.roomHold.until === 'string' ? { roomHold: m.roomHold as unknown as NonNullable<HostFact['roomHold']> } : {}),
      // LAND-SLOTS-NO-FIXED-BOUNDS: the guardian's measured load (hosts.ts writeHostFacts) — the land lane's room per host.
      ...(rowActor.get(name) === a && typeof m.factsAt === 'string' ? { factsAt: m.factsAt } : {}),
      ...(num(m.memAvailGb) !== null ? { memAvailGb: num(m.memAvailGb) } : {}),
      ...(typeof m.preemptible === 'boolean' ? { preemptible: m.preemptible } : {}),
      ...(m.bootPush === 'ok' || m.bootPush === 'missing' || m.bootPush === 'unprobed' ? { bootPush: m.bootPush } : {}),
      ...(num(m.repoMissingStreak) !== null ? { repoMissingStreak: num(m.repoMissingStreak)! } : {}),
      // Keep the measurement on the same owner as its registry health, even before the first sweep.
      ...(rowActor.get(name) === a && readiness ? { readiness, capability: m.capability } : {}),
      ...(rowActor.get(name) === a && isBodyRoom(m.bodyRoom) ? { bodyRoom: m.bodyRoom } : {}),
      // HOST-READINESS-GATE: when the registry health last changed (host-registry.ts) — a readiness row older than it is void
      ...(rowActor.get(name) === a && typeof m.registryHealthAt === 'string' ? { registryHealthAt: m.registryHealthAt } : {}),
      ...(rowActor.get(name) === a && typeof m.registryHealthRevision === 'number' ? { registryHealthRevision: m.registryHealthRevision } : {}),
      ...(rowActor.get(name) === a && a.createdAt ? { registeredAt: a.createdAt } : {}),
      ...(rowActor.get(name) === a ? { maintenance: isObj(m.maintenance) && (m.maintenance.phase === 'maintenance' || m.maintenance.phase === 'draining')
        ? { phase: m.maintenance.phase, reason: typeof m.maintenance.note === 'string' && m.maintenance.note.trim() ? m.maintenance.note : typeof m.maintenance.why === 'string' && m.maintenance.why.trim() ? m.maintenance.why : typeof m.healthNote === 'string' ? m.healthNote : null,
          windowEnd: typeof m.maintenance.windowEnd === 'string' && m.maintenance.windowEnd.trim() ? m.maintenance.windowEnd : null } : undefined } : {}),
      heldForDisk: health === 'reserved' && pol?.health !== 'reserved' && reservedForDisk(m) ? true : undefined,
      health, note, source: 'ledger',
    });
    sources.add('ledger');
  }

  // ── the HQ (CLOUD-HQ-FORMAL · 대표 12-03): the declared / lease-held HQ is the HQ — no office host is the HQ by default ──
  if (input.hqHost) {
    const name = input.hqHost;
    const prev = hosts.get(name) ?? { host: name, roles: [], paid: false, paidApproved: false, hq: false, health: 'unknown' as HostHealth, priority: 50, ncpu: null, note: null, source: 'policy' as FactSource };
    hosts.set(name, { ...prev, hq: true });
  }

  // ── LLM accounts (연료관 rows: `llm-account` kind, meta.usedPercent) ──
  const accounts: LlmAccountFact[] = [];
  for (const a of input.actors ?? []) {
    if (a.kind !== 'llm-account') continue;
    const id = a.id.replace(/^llm-account:/u, '');
    const [provider, account] = id.includes(':') ? [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)] : [String(a.meta.provider ?? id), String(a.meta.account ?? 'default')];
    accounts.push({ id: `${provider}:${account}`, provider: provider!, account: account!, usedPercent: num(a.meta.usedPercent), source: 'ledger' });
  }
  const accountNames: Record<string, readonly string[]> = { ...DEFAULT_ACCOUNT_NAMES };
  if (!pol.accountNames && accounts.length === 0) defaultsUsed.push('accountNames');
  for (const [p, names] of Object.entries(pol.accountNames ?? {})) { const l = strList(names); if (l) accountNames[p] = l; }
  for (const acc of accounts) {
    const cur = accountNames[acc.provider] ?? [];
    if (!cur.includes(acc.account)) accountNames[acc.provider] = [...cur, acc.account];
  }

  // ── review policy ──
  const pr = pol.review ?? {};
  if (!pol.review) defaultsUsed.push('review');
  const review: ReviewPolicy = {
    primary: typeof pr.primary === 'string' && pr.primary ? pr.primary : DEFAULT_REVIEW.primary,
    fallback: pr.fallback === null ? null : typeof pr.fallback === 'string' && pr.fallback ? pr.fallback : DEFAULT_REVIEW.fallback,
    fallbackAfterFailures: num(pr.fallbackAfterFailures) ?? DEFAULT_REVIEW.fallbackAfterFailures,
    fallbackMaxUsedPercent: num(pr.fallbackMaxUsedPercent) ?? DEFAULT_REVIEW.fallbackMaxUsedPercent,
    forbidden: strList(pr.forbidden) ?? DEFAULT_REVIEW.forbidden,
    also: strList(pr.also) ?? DEFAULT_REVIEW.also,
    fallbackWhenPrimaryUnavailable: typeof pr.fallbackWhenPrimaryUnavailable === 'boolean' ? pr.fallbackWhenPrimaryUnavailable : DEFAULT_REVIEW.fallbackWhenPrimaryUnavailable,
  };

  // ── LLM routing (routes × uses · LLM-ROUTE-ONE-SOURCE) ──
  const pl = pol.llm ?? {};
  if (!pol.llm) defaultsUsed.push('llm');
  const isRoute = (r: unknown): r is LlmRouteFact => !!r && typeof r === 'object' && typeof (r as LlmRouteFact).provider === 'string' && typeof (r as LlmRouteFact).model === 'string'
    && typeof (r as LlmRouteFact).engine === 'string' && strList((r as LlmRouteFact).accounts) !== null && ['subscription', 'credits', 'paid'].includes((r as LlmRouteFact).cost);
  const routes: Record<string, LlmRouteFact> = { ...DEFAULT_LLM.routes };
  for (const [k, r] of Object.entries(pl.routes ?? {})) { if (isRoute(r)) routes[k] = r; else warnings.push(`policy llm.routes.${k} is not a route — default kept`); }
  const uses: Record<string, LlmUseFact> = { ...DEFAULT_LLM.uses };
  // LLM-ROUTING-POLICY-PACK (대표 12-01): the loop voice order = graphs/policies/llm/uses.yaml loop-voice (primary ⊕ fallback route ids)
  // — over the code default · a policy-file `llm.uses.voice` (ops) still wins below.
  try {
    const { loadLlmPack } = require('./llm-pack.js') as typeof import('./llm-pack.js');
    const lv = (loadLlmPack().raw?.uses.uses as Record<string, { primary?: unknown; fallback?: unknown }> | undefined)?.['loop-voice'];
    const order = lv ? [lv.primary, ...(Array.isArray(lv.fallback) ? lv.fallback : [])].filter((x): x is string => typeof x === 'string' && x.startsWith('route:')).map(x => x.slice(6)) : [];
    if (order.length && order.every(id => routes[id])) uses.voice = { ...(uses.voice ?? {}), order };
    else if (order.length) warnings.push(`llm pack loop-voice names an unknown route (${order.filter(id => !routes[id]).join(',')}) — default kept`);
  } catch { /* the pack is read by its own lint — the default holds */ }
  for (const [k, u] of Object.entries(pl.uses ?? {})) { if (u && strList(u.order)) uses[k] = u; else warnings.push(`policy llm.uses.${k} has no order — default kept`); }
  const llm: LlmRouting = { routes, uses, alarmTo: typeof pl.alarmTo === 'string' && pl.alarmTo ? pl.alarmTo : DEFAULT_LLM.alarmTo };

  // ── caps · expiries · retry hosts ──
  if (!pol.caps) defaultsUsed.push('caps');
  const caps: Record<string, number> = { ...DEFAULT_CAPS };
  for (const [k, v] of Object.entries(pol.caps ?? {})) {
    if (capInRange(k, v)) caps[k] = v;
    else warnings.push(`policy caps.${k}=${JSON.stringify(v)} out of range (${/Percent$/u.test(k) ? '0..100' : '0..1'}) — default kept`);
  }
  if (!pol.expiries) defaultsUsed.push('expiries');
  const expiries: Record<string, string> = { ...DEFAULT_EXPIRIES };
  for (const [k, v] of Object.entries(pol.expiries ?? {})) { if (typeof v === 'string' && Number.isFinite(Date.parse(v))) expiries[k] = v; else warnings.push(`policy expiries.${k} is not a date — default kept`); }
  const retry = strList(pol.retryHosts);
  if (!retry) defaultsUsed.push('retryHosts');
  // CODEX-CREDIT-ACCOUNTS — no default on purpose (absent = unrestricted, the old behavior); a malformed list is dropped.
  const creditAccounts: Record<string, readonly string[]> = {};
  for (const [p, names] of Object.entries(pol.creditAccounts ?? {})) {
    const l = strList(names);
    if (l) creditAccounts[p] = l.map(n => n.trim()).filter(Boolean);
    else warnings.push(`policy creditAccounts.${p} is not a string list — ignored`);
  }

  if (defaultsUsed.length) { sources.add('default'); warnings.push(`default used: ${defaultsUsed.join(' · ')}`); }
  // ── HOSTS-FROM-REGISTRY-TAGS: effective tags · registry health (stronger exclusion wins) · retired hosts leave `hosts` ──
  const schema = input.tagSchema !== undefined ? input.tagSchema : tryHostTagSchema();
  const active: HostFact[] = []; const retired: HostFact[] = [];
  const reserved = activeReservations(input.reservations ?? [], now);
  for (const h of [...hosts.values()].sort((x, y) => x.priority - y.priority || x.host.localeCompare(y.host))) {
    const state = regState.get(h.host) ?? 'active';
    const explicit = regHealth.get(h.host) ?? null;
    // Expected-off remains excluded from routing, without counting an old failed probe as an outage.
    let health = explicit === 'standby' ? 'reserved' as const : h.health; let note = h.note;
    const mapped = explicit ? schema?.healthToRoute[explicit] : undefined;
    if (mapped && HEALTH_RANK[mapped] > HEALTH_RANK[health]) { health = mapped; note = `registry health ${explicit}${note ? ` · ${note}` : ''}`; }
    // A policy reservation is the strongest «no new work» short of unhealthy — no ledger «healthy» lifts it (start ≤ now < expiry).
    const held = reserved.find(r => r.host === h.host.toLowerCase());
    if (held && HEALTH_RANK.reserved > HEALTH_RANK[health]) { health = 'reserved'; note = `reservation: ${held.reason}${held.device ? ` (${held.device})` : ''}`; }
    const g = guardianFields.get(h.host);
    // One place: every reader of load1 (placement · stage caps · type-check lanes) judges the host by the same number.
    const used = knobOf({ guardian: g }, KNOB.cpuByUse) === 1 && h.load1 != null && h.cpuUsed != null ? { load1: h.cpuUsed, loadAverage: h.load1 } : {};
    // Effective tags already include legacy guardian roles and schema implications.
    const declared = declaredTags.get(h.host) ?? [];
    const billing = vmBilling.get(h.host);
    const tags = effectiveTags(billing ? [...declared.filter(t => !t.startsWith('billing:')), billing] : declared, h.roles, schema);
    const tier = billingTier(tags);
    const roles = tags.filter(tag => tag.startsWith('role:')).map(tag => tag.slice('role:'.length)).filter(isRole);
    const f: HostFact = { ...h, ...used, health, note, tags, roles, state,
      ...(tier ? { paid: tier !== 'local', preemptible: tier === 'spot' } : {}),
      registryHealth: registryHealthOf(explicit, holdsItself({ health, note }) ? 'healthy' : health, schema), ...(g ? { guardian: g } : {}) };
    (state === 'active' ? active : retired).push(f);
  }
  return {
    ...(input.hqHost ? { activeHqHost: input.hqHost } : {}),
    hosts: active,
    retiredHosts: retired,
    registryRead: input.actors !== null,
    ...(reserved.length ? { activeReservations: reserved } : {}),
    warmPoolQuotas: Object.fromEntries(Object.keys(DEFAULT_WARM_POOL_QUOTAS).map(host => [host, {
      ...DEFAULT_WARM_POOL_QUOTAS[host], ...pol.warmPoolQuotas?.[host],
    }])),
    accounts, accountNames, review, llm, caps: caps as Caps, expiries,
    retryHosts: retry ?? DEFAULT_RETRY_HOSTS,
    creditAccounts,
    resolvedAt: now.toISOString(),
    sources: [...sources], warnings,
  };
}

// ── live reads (never throw) ──

export interface ReadOptions { readonly policyFile?: string; readonly ledgerPath?: string; readonly now?: Date; readonly fresh?: boolean; readonly allowFallback?: boolean; readonly closedWorld?: boolean; readonly tagSchema?: import('./host-tags.js').HostTagSchema | null }

interface WorldActorsCache {
  readonly v: 1;
  readonly ledgerPath: string;
  readonly readAt: string;
  readonly actors: readonly ActorLike[];
}

export function worldActorsCachePath(stateRoot = elanousStateRoot()): string {
  return join(stateRoot, 'resource-facts', 'last-world-actors.json');
}

function resolvedLedgerPath(ledgerPath?: string): string {
  if (ledgerPath) return ledgerPath;
  const envPath = process.env.RESOURCE_FACTS_LEDGER?.trim();
  if (envPath) return envPath;
  const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
  return r.resourceLedgerPath();
}

function isActorLike(v: unknown): v is ActorLike {
  if (!isObj(v)) return false;
  return typeof v.id === 'string' && typeof v.kind === 'string'
    && (v.host === null || typeof v.host === 'string')
    && typeof v.declaredState === 'string' && typeof v.state === 'string'
    && (v.reason === null || typeof v.reason === 'string')
    && isObj(v.meta);
}

function loadWorldActorsCache(ledgerPath: string, cacheFile = worldActorsCachePath()): WorldActorsCache | null {
  try {
    if (!existsSync(cacheFile)) return null;
    const j = JSON.parse(readFileSync(cacheFile, 'utf8')) as Record<string, unknown>;
    if (!isObj(j) || j.v !== 1 || j.ledgerPath !== ledgerPath || typeof j.readAt !== 'string' || !Number.isFinite(Date.parse(j.readAt)) || !Array.isArray(j.actors)) return null;
    if (!j.actors.every(isActorLike)) return null;
    return { v: 1, ledgerPath: j.ledgerPath, readAt: j.readAt, actors: j.actors };
  } catch {
    return null;
  }
}

function saveWorldActorsCache(ledgerPath: string, actors: readonly ActorLike[], now: Date, cacheFile = worldActorsCachePath()): void {
  try {
    const dir = dirname(cacheFile);
    if (refuseProductionLedgerWriteInTest(dir, 'resource-facts-cache')) return;
    const actorsJson = JSON.stringify(actors);
    const existing = loadWorldActorsCache(ledgerPath, cacheFile);
    if (existing && JSON.stringify(existing.actors) === actorsJson) return;
    mkdirSync(dir, { recursive: true });
    const tmp = `${cacheFile}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ v: 1, ledgerPath, readAt: now.toISOString(), actors }));
      renameSync(tmp, cacheFile);
    } catch {
      try { rmSync(tmp, { force: true }); } catch { /* ignore cleanup failure */ }
    }
  } catch { /* cache persistence must never break callers */ }
}

export function readPolicyFile(path = policyPath()): { policy: PolicyFile | null; warning: string | null } {
  try {
    if (!existsSync(path)) return { policy: null, warning: null };
    const j = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { policy: null, warning: `policy ${path} is not an object — ignored` };
    return { policy: j as PolicyFile, warning: null };
  } catch (e) {
    return { policy: null, warning: `policy ${path} unreadable (${(e as Error).message.slice(0, 80)}) — ignored` };
  }
}

export function readWorldActors(ledgerPath?: string, now = new Date(), only?: Parameters<typeof import('../../resource-ledger/world-registry.js').finishWorld>[2]): { actors: ActorLike[] | null; warning: string | null } {
  try {
    const r = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const w = require('../../resource-ledger/world-registry.js') as typeof import('../../resource-ledger/world-registry.js');
    const path = ledgerPath ?? (process.env.RESOURCE_FACTS_LEDGER?.trim() || r.resourceLedgerPath());
    if (!existsSync(path)) return { actors: null, warning: `world ledger missing (${path})` };
    // GATE-DESK-ROOM-PHASE-SLOW: the world fold continues from the room view's byte offset (memo) — not a whole-ledger parse per process
    const rv = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
    return { actors: w.finishWorld(rv.readRoomLedgerView(path).worldFold, now, only).actors, warning: null };
  } catch (e) {
    return { actors: null, warning: `world ledger unreadable (${(e as Error).message.slice(0, 80)})` };
  }
}

let cache: { key: string; at: number; expires: number; facts: ResourceFacts } | null = null;
const warned = new Set<string>();

/** The facts now (cached FACTS_TTL_MS per policy/ledger path). Never throws. */
export function resourceFacts(opts: ReadOptions = {}): ResourceFacts {
  const now = opts.now ?? new Date();
  const pfile = opts.policyFile ?? policyPath();
  const allowFallback = opts.allowFallback !== false;
  const key = `${pfile}|${opts.ledgerPath ?? process.env.RESOURCE_FACTS_LEDGER ?? ''}|${opts.closedWorld === true}`;
  if (!opts.fresh && cache && cache.key === key && now.getTime() < cache.expires && now.getTime() >= cache.at && (allowFallback || cache.facts.fallbackAgeMin === undefined)) return cache.facts;
  let facts: ResourceFacts;
  try {
    const p = readPolicyFile(pfile);
    const ledger = resolvedLedgerPath(opts.ledgerPath);
    const w = readWorldActors(ledger, now);
    let actors = w.actors;
    const warnings = [p.warning, w.warning].filter((x): x is string => !!x);
    // Explicit ledger roles (including an empty removal) and role tags are authoritative.
    // Rows without either can safely import their file-only roles under the ledger lock.
    if (actors !== null && p.policy?.hosts) {
      const existing = new Set(actors.filter(a => (a.kind === 'host' || a.kind === 'vm') &&
        (Array.isArray(a.meta.roles) || (strList(a.meta.tags) ?? []).some(t => t.startsWith('role:'))))
        .map(a => a.host ?? a.id.replace(/^(host|vm):/u, '')));
      let changed = false;
      for (const [host, row] of Object.entries(p.policy.hosts)) {
        const roles = strList(row?.roles)?.filter(isRole);
        if (!roles?.length || existing.has(host)) continue;
        try {
          const registry = require('../../resource-ledger/host-registry.js') as typeof import('../../resource-ledger/host-registry.js');
          const result = registry.migratePolicyHostRoles(host, roles, { ledgerPath: ledger, now });
          if (result.result === 'applied') changed = true;
          else if (result.result !== 'noop') warnings.push(`host role migration ${host}: ${result.why}`);
        } catch (e) {
          warnings.push(`host role migration ${host} failed: ${(e as Error).message.slice(0, 120)}`);
        }
      }
      if (changed) {
        // Migration appended after the initial room snapshot. Discard the disposable
        // checkpoint so the refreshed fold saves the whole migrated ledger.
        const room = require('../../resource-ledger/room-view.js') as typeof import('../../resource-ledger/room-view.js');
        try { rmSync(room.roomViewMemoPath(ledger), { force: true }); } catch { /* cache eviction is best effort */ }
        room.resetRoomViewMemory();
        const refreshed = readWorldActors(ledger, now);
        if (refreshed.actors === null) warnings.push(refreshed.warning ?? 'world ledger unreadable after host role migration');
        actors = refreshed.actors;
      }
    }
    let fallbackAgeMin: number | undefined;
    if (actors !== null) {
      saveWorldActorsCache(ledger, actors, now);
    } else if (allowFallback) {
      const maxAgeMin = liveAvailabilityPolicy().ledgerFallbackMaxAgeMin ?? 0;
      const cached = maxAgeMin > 0 ? loadWorldActorsCache(ledger) : null;
      if (cached) {
        const ageMs = now.getTime() - Date.parse(cached.readAt);
        if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= maxAgeMin * 60_000) {
          fallbackAgeMin = Math.floor(ageMs / 60_000);
          actors = [...cached.actors];
          warnings.push(`using cached world ledger from ${fallbackAgeMin} min ago`);
        }
      }
    }
    facts = resolveFacts({ actors, policy: p.policy, ...(opts.closedWorld ? { ledger: null } : {}), warnings, now, hqHost: liveHqHost(), reservations: liveReservations(), ...(opts.tagSchema !== undefined ? { tagSchema: opts.tagSchema } : {}) });
    if (fallbackAgeMin !== undefined) facts = { ...facts, fallbackAgeMin };
  } catch (e) {
    facts = resolveFacts({ actors: null, policy: null, ...(opts.closedWorld ? { ledger: null } : {}), reservations: liveReservations(), warnings: [`resolver failed (${(e as Error).message.slice(0, 80)})`], now });
  }
  for (const msg of facts.warnings) {
    if (warned.has(msg)) continue;
    warned.add(msg);
    try { debug.log('resource-facts', 'fallback', { warning: msg, policy: pfile }, { level: 'warn' }); } catch { /* observation must not break callers */ }
  }
  // A cached reading must not outlive its inclusive freshness window.
  let expires = now.getTime() + FACTS_TTL_MS;
  const maxAge = loadMaxAgeMs();
  for (const row of [...facts.hosts, ...(facts.retiredHosts ?? [])]) {
    if (row.loadAt) expires = Math.min(expires, Date.parse(row.loadAt) + maxAge + 1);
  }
  cache = { key, at: now.getTime(), expires, facts };
  return facts;
}

/** The HQ host for the live facts (lease holder ⊕ federation.yaml declaration · never throws → null). */
function liveHqHost(): string | null {
  try { return (require('../../hq/declaration.js') as typeof import('../../hq/declaration.js')).declaredHqHost(); } catch { return null; }
}

/** Tests / sims: drop the cache (and the once-per-message warning memory). */
let factsGeneration = 0;
export function resourceFactsGeneration(): number { return factsGeneration; }
export function resetResourceFactsCache(): void { cache = null; warned.clear(); factsGeneration++; }

/** One named expiry as epoch ms (NaN when unknown). */
export function expiryOf(name: string, facts: ResourceFacts = resourceFacts()): number {
  const v = facts.expiries[name];
  return v ? Date.parse(v) : Number.NaN;
}

/** One cap/threshold. */
export function capOf<K extends keyof Caps & string>(name: K, facts: ResourceFacts = resourceFacts()): number {
  return facts.caps[name] ?? DEFAULT_CAPS[name] ?? Number.NaN;
}

/** The review mix as written (graphs/policies/llm/uses.yaml uses.review · the `review-mix` pack view): the ACP backends its
 *  reviewers run over (`reviewers.<id>.acp_backend` — claude · agy) and the shared forbid list. Unreadable pack → nothing extra
 *  (the resource-facts review policy alone still answers). */
export interface ReviewMixFacts { readonly acpBackends: readonly string[]; readonly forbid: readonly string[] }
export function reviewMixFacts(view?: Record<string, unknown>): ReviewMixFacts {
  try {
    const v = view ?? llmPackView('review-mix');
    const reviewers = v.reviewers && typeof v.reviewers === 'object' && !Array.isArray(v.reviewers) ? Object.values(v.reviewers as Record<string, unknown>) : [];
    const acpBackends = reviewers.map(r => (r && typeof r === 'object' ? (r as Record<string, unknown>).acp_backend : undefined))
      .filter((b): b is string => typeof b === 'string' && b.length > 0).map(b => b.toLowerCase());
    const forbid = Array.isArray(v.forbid) ? v.forbid.filter((f): f is string => typeof f === 'string').map(f => f.toLowerCase()) : [];
    return { acpBackends, forbid };
  } catch { return { acpBackends: [], forbid: [] }; }
}

const isForbiddenReviewer = (m: string, policy: ReviewPolicy, mix: ReviewMixFacts): boolean =>
  [...policy.forbidden.map(f => f.toLowerCase()), ...mix.forbid].some(f => f && m.includes(f));

/** Does a responding model id count as a review under the policy? `role` = which slot it filled. An `acp:<backend>/<model>` id
 *  counts when the review mix (uses.yaml uses.review.reviewers) runs a reviewer over that ACP backend. Forbidden first. */
export function acceptReviewModel(model: string, policy: ReviewPolicy = resourceFacts().review, mix: ReviewMixFacts = reviewMixFacts()): { ok: boolean; role: 'primary' | 'fallback' | null; why: string } {
  const m = model.toLowerCase();
  if (!m) return { ok: false, role: null, why: 'no model recorded' };
  if (isForbiddenReviewer(m, policy, mix)) return { ok: false, role: null, why: `${model} is a forbidden reviewer` };
  if (m.includes(policy.primary.toLowerCase())) return { ok: true, role: 'primary', why: `${model} = primary reviewer` };
  const acp = /^acp:([^/\s]+)\//.exec(m)?.[1];
  if (acp && mix.acpBackends.includes(acp)) return { ok: true, role: 'primary', why: `${model} = review mix reviewer over ACP backend ${acp}` };
  const also = (policy.also ?? []).find(f => m.includes(f.toLowerCase()));
  if (also) return { ok: true, role: 'primary', why: `${model} = reviewer (${also} · asked between primary and fallback)` };
  if (policy.fallback && m.includes(policy.fallback.toLowerCase())) return { ok: true, role: 'fallback', why: `${model} = fallback reviewer (reviewer=${policy.fallback}(fallback))` };
  return { ok: false, role: null, why: `${model} is neither primary (${policy.primary}) nor fallback (${policy.fallback ?? '-'})` };
}

/** A review record's model fields judged together. `respondedModel` may be a bare alias the backend answered with
 *  (`opus[1m]` — no provider · no `:` or `/`); the requested route in `model` (`acp:claude/opus`) then names the reviewer.
 *  Any forbidden field refuses; otherwise the record counts when one field is accepted. */
export function acceptReviewRecord(r: { readonly respondedModel?: unknown; readonly model?: unknown },
  policy: ReviewPolicy = resourceFacts().review, mix: ReviewMixFacts = reviewMixFacts()): { ok: boolean; role: 'primary' | 'fallback' | null; why: string; model: string } {
  const fields = [r.respondedModel, r.model].filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim());
  if (!fields.length) return { ok: false, role: null, why: 'no model recorded', model: '' };
  const banned = fields.find(f => isForbiddenReviewer(f.toLowerCase(), policy, mix));
  if (banned) return { ok: false, role: null, why: `${banned} is a forbidden reviewer`, model: banned };
  const isAlias = (f: string): boolean => !/[:/]/.test(f);
  const order = [...fields.filter(f => !isAlias(f)), ...fields.filter(isAlias)];
  let last = { ok: false, role: null as 'primary' | 'fallback' | null, why: 'no model accepted' };
  for (const f of order) {
    const v = acceptReviewModel(f, policy, mix);
    if (v.ok) return { ...v, model: f };
    last = v;
  }
  return { ...last, model: order[0]! };
}
