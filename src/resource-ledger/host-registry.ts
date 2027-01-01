// HOSTS-FROM-REGISTRY-TAGS (0.4.6 P0 · 대표 12-05 15:43 · 15:45 «수호자는 원장을 넥서스와 연계해서 관리하고 이것의 CRUD 를 잘 관리»).
// The host / cloud VM registry's one write door and GUARDIAN's cloud reconcile.
//
// S: the registry rows already lived in the nexus world registry (lease ledger `world-actor` · kind host|vm), but any seat could
//    write them with free text, and hosts.json · cloud-vm.sh · a cron line · an env list each kept their own copy.
// C: deleting aws1 (12-05 15:33) needed a hand edit per copy; nobody owned «the cloud says X, the registry says Y».
// Q: what does a write look like so the registry stays the one source, and how does GUARDIAN keep it equal to the clouds?
// A: `writeHost(…)` — one function behind `eln world host add|tag|retire|rm|restore|set` (and the nexus API):
//      · actor check   — writers = host-registry.yaml `writers` (GUARDIAN · CROWN · loop:guardian); anyone else only proposes
//                        (a `world-host-proposal` row · result proposed); GUARDIAN-only fields refuse even CROWN
//      · validation    — every tag against the YAML axes, state/health against their lists, capacity keys against capacity_fields
//                        ⊕ capacity_knobs (GUARDIAN-CAPACITY-KNOBS-IN-LEDGER · a knob outside its [min, max] is refused whole)
//      · idempotent    — the planned row is compared with the folded row; equal = `noop`, nothing appended
//      · audit         — an applied write is one `world-actor` row (by · at · meta.registryOp · meta.registryReason); a non-applied
//                        write is one `world-host-proposal` row. Nothing is ever deleted: rm = state removed (retire=never).
//    `detectDrift(…)` (pure) ⊕ `reconcileClouds(…)` (live · src/fleet/cloud-host-inventory.ts) — GUARDIAN's reconcile; the safe
//    self-heals apply, the rest stay proposals, a failed act escalates.
// 세 얼굴: 관측 = `eln world host ls|show|proposals` ⊕ `eln world host reconcile --json` · 판단 근거 = graphs/policies/host-registry.yaml ⊕
//          the folded row ⊕ the provider census · 수복과 인계 = retire moves every consumer (tag selectors drop the host); drift →
//          proposal or safe self-heal; a failed act → escalate_to (OP door → 대표 Telegram).
import { billingTier } from '../kit/resource-facts/spot-fact.js';
import { effectiveTags, loadHostTagSchema, tagError, type HostTagSchema } from '../kit/resource-facts/host-tags.js';
import { checkKnobWrite } from '../kit/resource-facts/cap-knobs.js';
import { HOST_ROLES, type HostFact, type HostRole } from '../kit/resource-facts/types.js';
import type { WorldActorFields, WorldHostProposalEvent, WorldLedgerEvent } from './world-ledger-events.js';
import type { WorldActor } from './world-types.js';

export const HOST_OPS = ['add', 'tag', 'set', 'retire', 'rm', 'restore'] as const;
export type HostOp = typeof HOST_OPS[number];

export interface HostWrite {
  readonly op: HostOp;
  readonly host: string;
  /** The writer (seat / actor id). */
  readonly by: string;
  /** Why — required on every write (the audit row carries it). */
  readonly reason: string;
  /** add only: host (a machine we own / office) or vm (a cloud VM). Default vm when a cloud:<p> tag is given, else host. */
  readonly kind?: 'host' | 'vm';
  readonly addTags?: readonly string[];
  readonly removeTags?: readonly string[];
  readonly roles?: readonly string[];
  /** GUARDIAN-only fields. */
  readonly health?: string;
  readonly lastHeartbeatAt?: string;
  readonly lastHeartbeatSource?: string;
  readonly restoreEta?: string;
  readonly lastSanitizeAt?: string;
  readonly sanitizeVerdict?: string;
  readonly goldenImage?: string;
  /** Measured facts (capacity_fields) ⊕ capacity knobs (capacity_knobs · GUARDIAN-CAPACITY-KNOBS-IN-LEDGER) · a knob set to null
   *  is unset (the host goes back to the YAML default). */
  readonly capacity?: Readonly<Record<string, number | null>>;
  /** Guardian pool loan and idle observations, stored on the registry row. */
  readonly poolLoans?: Readonly<Record<string, unknown>>;
}

export interface HostWritePlan {
  readonly result: 'applied' | 'noop' | 'proposed' | 'refused';
  readonly why: string;
  readonly events: WorldLedgerEvent[];
  readonly before: HostRow | null;
  readonly after: HostRow | null;
}

/** The registry view of one host row (what the CRUD compares). */
export interface HostRow {
  readonly host: string;
  readonly kind: 'host' | 'vm';
  readonly registered: boolean;
  readonly tags: readonly string[];
  readonly roles?: readonly string[];
  readonly state: string;
  readonly health: string | null;
  readonly registryHealthRevision?: number;
  readonly guardian: Readonly<Record<string, unknown>>;
}

const GUARDIAN_FIELDS = ['health', 'lastHeartbeatAt', 'lastHeartbeatSource', 'lastSanitizeAt', 'restoreEta', 'sanitizeVerdict', 'goldenImage', 'capacity', 'poolLoans'] as const;
const HOST_NAME = /^[a-z0-9][a-z0-9._-]{0,62}$/iu;
const norm = (s: string): string => s.trim();
const isWriter = (by: string, list: readonly string[]): boolean => list.some(w => w.toLowerCase() === by.trim().toLowerCase());

export const hostActorId = (kind: 'host' | 'vm', host: string): string => `${kind}:${host}`;

/** Pure: the registry row of a host from folded actors (host:<h> preferred over vm:<h>), or null. */
export function hostRowOf(actors: readonly Pick<WorldActor, 'id' | 'kind' | 'host' | 'registered' | 'meta'>[], host: string): HostRow | null {
  const rows = actors.filter(a => (a.kind === 'host' || a.kind === 'vm') && (a.host === host || a.id === `host:${host}` || a.id === `vm:${host}`));
  const a = rows.find(r => r.kind === 'host') ?? rows[0];
  if (!a) return null;
  const m = a.meta ?? {};
  const guardian: Record<string, unknown> = {};
  for (const k of GUARDIAN_FIELDS) if (k !== 'health' && m[k] !== undefined) guardian[k] = m[k];
  return {
    host, kind: a.kind as 'host' | 'vm', registered: a.registered,
    tags: Array.isArray(m.tags) ? (m.tags as unknown[]).filter((t): t is string => typeof t === 'string') : [],
    ...(Array.isArray(m.roles) ? { roles: (m.roles as unknown[]).filter((r): r is string => typeof r === 'string') } : {}),
    state: typeof m.registryState === 'string' ? m.registryState : 'active',
    health: typeof m.registryHealth === 'string' ? m.registryHealth : null,
    ...(typeof m.registryHealthRevision === 'number' ? { registryHealthRevision: m.registryHealthRevision } : {}),
    guardian,
  };
}

/** Read explicit placement retirement from the host registry and GUARDIAN’s spot fleet. */
export function readRetiredPlacementHosts(stateRoot: string, now: Date): ReadonlySet<string> {
  const retired = new Set<string>();
  try {
    const rl = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
    const { foldWorld } = require('./world-registry.js') as typeof import('./world-registry.js');
    const events = rl.readResourceLedgerShared(rl.resourceLedgerPath(stateRoot));
    const declarations = events.filter(e => e.event === 'world-actor' && e.actor.mode === 'owner' && (e.actor.kind === 'host' || e.actor.kind === 'vm'));
    const actors = foldWorld(declarations, now).actors;
    const active = new Set<string>();
    for (const actor of actors) {
      if ((actor.kind !== 'host' && actor.kind !== 'vm') || !actor.registered || !actor.host) continue;
      if (actor.id === hostActorId(actor.kind, actor.host) && actor.declaredState === 'off' && actor.meta.registryState === 'retired') {
        retired.add(actor.host);
      } else {
        active.add(actor.host);
      }
    }
    for (const host of active) retired.delete(host);
  } catch { /* unreadable registry supplies no retirement evidence */ }
  try {
    const { isOperatingHouse } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
    const { seatStateRoot } = require('../seat/seat-identity.js') as typeof import('../seat/seat-identity.js');
    const seatState = process.env.ELANOUS_SEAT_STATE ?? (isOperatingHouse(stateRoot) ? seatStateRoot() : null);
    if (seatState) {
      const { resRoot } = require('../res-graphs/burst.js') as typeof import('../res-graphs/burst.js');
      const { loadFleet } = require('../res-graphs/spot-workers.js') as typeof import('../res-graphs/spot-workers.js');
      // The spot watch removes its placement row before persisting gone. Legacy spot rows may never have had a registry actor.
      for (const worker of loadFleet(resRoot(seatState)).workers) {
        if (worker.state === 'gone' || worker.state === 'retired') retired.add(worker.host);
      }
    }
  } catch { /* unreadable fleet supplies no retirement evidence */ }
  return retired;
}

/** Pure: the registryReason of the newest world-actor row that changed — or explicitly set — this host's registry health (host:<h> or
 *  vm:<h>) — not the newest row's reason (a tag / proposal row carries the old health with its own reason). null = no health change seen. */
export function healthReasonOf(events: readonly { event: string }[], host: string): string | null {
  let prev: unknown; let reason: string | null = null;
  for (const e of events) {
    if (e.event !== 'world-actor') continue;
    const a = (e as unknown as { actor?: { id?: string; meta?: Record<string, unknown> } }).actor;
    if (!a || (a.id !== `host:${host}` && a.id !== `vm:${host}`) || !a.meta || !('registryHealth' in a.meta)) continue;
    const h = a.meta.registryHealth;
    // a write that moved health, or one that named the health explicitly (an operator's maintenance hold on a host already down)
    if (h !== prev || a.meta.registryHealthSet === true) reason = typeof a.meta.registryReason === 'string' ? a.meta.registryReason : null;
    prev = h;
  }
  return reason;
}

const sameRow = (a: HostRow | null, b: HostRow): boolean => !!a && a.registered === b.registered && a.state === b.state && a.health === b.health
  && JSON.stringify([...a.tags].sort()) === JSON.stringify([...b.tags].sort())
  && JSON.stringify(a.roles ? [...a.roles].sort() : null) === JSON.stringify(b.roles ? [...b.roles].sort() : null)
  && JSON.stringify(a.guardian) === JSON.stringify(b.guardian);

/** Pure: validate a write against the schema · null = valid. */
export function validateHostWrite(w: HostWrite, schema: HostTagSchema): string | null {
  if (!(HOST_OPS as readonly string[]).includes(w.op)) return `unknown op ${w.op}`;
  if (!HOST_NAME.test(w.host)) return `bad host name «${w.host}»`;
  if (!w.reason?.trim()) return 'a reason is required on every registry write';
  for (const t of [...(w.addTags ?? []), ...(w.removeTags ?? [])]) { const e = tagError(t, schema); if (e) return e; }
  if (w.health !== undefined && !schema.health.includes(w.health)) return `unknown health «${w.health}» (allowed: ${schema.health.join(' · ')})`;
  if (w.restoreEta !== undefined && w.health !== 'sanitizing') return 'A restore ETA requires sanitizing health';
  for (const k of ['lastHeartbeatAt', 'lastSanitizeAt', 'restoreEta'] as const) if (w[k] !== undefined && !Number.isFinite(Date.parse(w[k]!))) return `${k} is not a timestamp`;
  if (w.capacity) for (const [k, v] of Object.entries(w.capacity)) {
    // GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: a knob is checked against its YAML range (refused outside it · never clamped silently).
    const knob = checkKnobWrite(k, v, schema, routePurposes());
    if (knob.knob) { if (knob.error) return knob.error; continue; }
    const knobs = Object.keys(schema.capacityKnobs ?? {});
    if (!schema.capacityFields.includes(k)) return `unknown capacity field «${k}» (allowed: ${[...schema.capacityFields, ...knobs].join(' · ')})`;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return `capacity.${k} must be a number ≥ 0`;
  }
  return null;
}

const guardianFieldsIn = (w: HostWrite): string[] => GUARDIAN_FIELDS.filter(k => w[k] !== undefined);
/** The capacity map after a write: keys merged, a null value removes the key (a knob back to its YAML default). */
const mergeCapacity = (cur: unknown, patch: Readonly<Record<string, number | null>>): Record<string, number> => {
  const out: Record<string, number> = { ...(cur && typeof cur === 'object' ? cur as Record<string, number> : {}) };
  for (const [k, v] of Object.entries(patch)) { if (v === null) delete out[k]; else out[k] = v; }
  return out;
};
let purposesCache: readonly string[] | null = null;
/** The route purposes a per-purpose knob may name (route.ts ROUTE_PURPOSES · lazy: route.ts pulls the probe stack). */
function routePurposes(): readonly string[] {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return purposesCache ??= (require('../kit/resource-facts/route.js') as typeof import('../kit/resource-facts/route.js')).ROUTE_PURPOSES;
}

/** Pure: plan one write against the current row — the whole CRUD contract (authority · validation · idempotency · audit). */
/** `healthReason` = the reason of the write that last set the current health (healthReasonOf) — a write that names the health with a
 *  different reason is applied even when the row is otherwise unchanged (HOST-HEALTH-REASON-OPERATOR-HOLD r1). */
/** `confirmed` = GUARDIAN-DIRECTOR-PRIORITY's seat check, computed only inside writeHostConfirmed (never read from the write itself). */
export function planHostWrite(current: HostRow | null, w: HostWrite, schema: HostTagSchema, at: string, healthReason: string | null = null, confirmed?: boolean, preserveLegacyHealth = false, preserveRetiredHealth = false): HostWritePlan {
  const by = norm(w.by);
  const change: Record<string, unknown> = {};
  for (const k of ['addTags', 'removeTags', 'kind', ...GUARDIAN_FIELDS] as const) if (w[k] !== undefined) change[k] = w[k];
  const proposal = (result: 'proposed' | 'refused', why: string): HostWritePlan => {
    const ev: WorldHostProposalEvent = { event: 'world-host-proposal', at, by: by || 'unknown', host: w.host, op: w.op, change, reason: w.reason?.trim() || '(none)', result, why,
      ...(confirmed !== undefined ? { byConfirmed: confirmed } : {}) };
    return { result, why, events: [ev], before: current, after: null };
  };
  // A row without an explicit registry health reads as ready everywhere else (registryHealthOf): only a stated other health refuses.
  if (w.poolLoans !== undefined && (!current?.registered || current.state !== 'active' || (current.health ?? 'ready') !== 'ready'))
    return { result: 'noop', why: 'Pool row disappeared or is not active and ready', before: current, after: current, events: [] };
  const invalid = validateHostWrite(w, schema);
  if (invalid) return proposal('refused', invalid);
  if (!isWriter(by, schema.writers)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const policy = (require('./host-proposals.js') as typeof import('./host-proposals.js')).tryProposalPolicy();
    if (!policy) return proposal('proposed', 'proposal recorded — guardian policy unavailable; application time and checks are unknown');
    const applies = isWriter(by, policy.applyFrom);
    return proposal('proposed', applies
      ? 'proposal recorded — on a guardian pulse, subject to queue and expiry, automatically applied without human judgment after validation, availability and active-work checks (ready also requires a non-failed observation)'
      : 'proposal recorded — proposer is outside proposals.apply_from; left for CROWN review, not automatically applied');
  }
  const gf = guardianFieldsIn(w);
  if (gf.length && !isWriter(by, schema.guardianWriters)) return proposal('refused', `${gf.join(' · ')} ${gf.length > 1 ? 'are' : 'is'} written by GUARDIAN only`);
  if (w.op !== 'add' && (!current || !current.registered)) return proposal('refused', `${w.host} is not in the registry — add it first`);

  const kind = current?.kind ?? w.kind ?? ((w.addTags ?? []).some(t => /^cloud:(gcp|aws|runpod)$/u.test(t)) ? 'vm' : 'host');
  const tags = new Set(current?.tags ?? []);
  for (const t of w.addTags ?? []) tags.add(t);
  for (const t of w.removeTags ?? []) tags.delete(t);
  let state = current?.state ?? 'active';
  if ((w.op === 'add' && !(preserveLegacyHealth && current?.registered)) || w.op === 'restore') state = 'active';
  if (w.op === 'retire') state = 'retired';
  if (w.op === 'rm') state = 'removed';
  let health = w.health ?? current?.health ?? null;
  if ((w.op === 'retire' || w.op === 'rm') && isWriter(by, schema.guardianWriters) && !preserveRetiredHealth) health = 'retired';
  if (w.op === 'add' && !current?.registered && health === null && isWriter(by, schema.guardianWriters) && !preserveLegacyHealth) health = 'onboarding';
  // A restored row is no longer retired: it comes back onboarding until GUARDIAN says ready (never straight into consumers).
  if (w.op === 'restore' && (health === 'retired' || health === null)) health = 'onboarding';
  const guardian: Record<string, unknown> = { ...(current?.guardian ?? {}) };
  for (const k of GUARDIAN_FIELDS) if (k !== 'health' && w[k] !== undefined) guardian[k] = k === 'capacity' ? mergeCapacity(guardian.capacity, w.capacity!) : w[k];
  if (guardian.restoreEta && w.health && !w.restoreEta && current?.health !== w.health) guardian.restoreEta = null;
  // The ledger lock orders even multiple health changes in one millisecond.
  const changedHealth = health !== null && health !== (current?.health ?? null);
  const revision = changedHealth ? (current?.registryHealthRevision ?? 0) + 1 : current?.registryHealthRevision;
  let roles = current?.roles ? [...current.roles] : undefined;
  // Even removing a role that was never tagged is a decision: retain an explicit
  // empty role list so a later legacy-policy migration cannot restore it.
  if (roles === undefined && w.removeTags?.some(t => t.startsWith('role:'))) roles = [];
  if (w.roles !== undefined) roles = [...w.roles];
  else if (roles) {
    const roleSet = new Set(roles);
    for (const t of w.removeTags ?? []) if (t.startsWith('role:')) roleSet.delete(t.slice(5));
    roles = [...roleSet];
  }
  const after: HostRow = { host: w.host,
    ...(revision !== undefined ? { registryHealthRevision: revision } : {}),
    kind, registered: true, tags: [...tags].sort(), ...(roles !== undefined ? { roles: [...roles].sort() } : {}), state, health, guardian };
  // HOST-HEALTH-REASON-OPERATOR-HOLD r1: `set --health down --reason 'maintenance …'` on a host already down for a transport reason
  // changes no row field but changes WHY it is down — dropping it as a noop left the transport reason and the probes lifted the hold.
  const reasonMoves = w.health !== undefined && health === current?.health && w.reason.trim() !== (healthReason ?? '').trim();
  if (sameRow(current, after) && !reasonMoves) return { result: 'noop', why: `${w.host} already ${w.op === 'tag' || w.op === 'set' ? 'has that' : state} — nothing written`, events: [], before: current, after };

  const meta: Record<string, unknown> = { tags: after.tags, ...(after.roles !== undefined ? { roles: after.roles } : {}), registryState: state, registryOp: w.op, registryReason: w.reason.trim(), registryBy: by, ...guardian };
  if (health !== null) meta.registryHealth = health;
  // HOST-READINESS-GATE (OP 12-19 «전환 시각보다 새로운 측정만 유효»): the moment the health changed — a readiness verdict measured
  // before it says nothing about the machine after it (kit/host-readiness readinessBlocks voids it)
  if (changedHealth) {
    meta.registryHealthAt = at;
    meta.registryHealthRevision = revision;
  }
  // HOST-HEALTH-REASON-OPERATOR-HOLD: this write named the health itself (even unchanged) — its reason is the health reason
  if (w.health !== undefined) meta.registryHealthSet = true;
  const actor: WorldActorFields = {
    id: hostActorId(kind, w.host), kind, mode: 'owner', host: w.host, meta,
    ...(current?.registered ? {} : { registered: true, owner: 'GUARDIAN', purpose: `${kind === 'vm' ? 'cloud VM' : 'machine'} ${w.host}`, heartbeatSource: 'host-registry' }),
    // A retired / removed row is declared off: the world registry judges it off and pre-tag consumers (declaredState) drop it too.
    ...(state === 'active' ? (current && current.state !== 'active' ? { declaredState: 'live' as const } : {}) : { declaredState: 'off' as const }),
  };
  return { result: 'applied', why: `${w.op} ${w.host} · state ${state}${health ? ` · health ${health}` : ''} · tags ${after.tags.join(',') || '-'}`,
    events: [{ event: 'world-actor', at, by, actor }], before: current, after };
}

// ── live write ──
export interface WriteDeps {
  /** Asked under the ledger lock with the row as it is now and the reason of its newest write. */
  readonly guard?: (row: HostRow | null, reason: string | null) => boolean; readonly ledgerPath?: string; readonly policyFile?: string; readonly now?: Date; readonly schema?: HostTagSchema; readonly proposalSafety?: boolean; readonly proposalKey?: string; readonly leaseDeps?: import('../secret/static-lease.js').StaticLeaseDeps }

/** Apply one write to the live ledger (one lock · one append, or none on noop). Never throws on refusal — returns the plan. */
export function writeHost(w: HostWrite, deps: WriteDeps = {}): HostWritePlan {
  return applyHostWrite(w, deps);
}

/** Import legacy role declarations without inventing a new health observation. */
export function migratePolicyHostRoles(host: string, roles: readonly string[], deps: WriteDeps): HostWritePlan {
  return applyHostWrite({ op: 'add', host, by: 'GUARDIAN', reason: 'migrate policy-only host roles', roles }, {
    ...deps, guard: current => current === null ||
      (current.roles === undefined && !current.tags.some(t => t.startsWith('role:'))),
  }, undefined, undefined, true);
}

/** GUARDIAN-DIRECTOR-PRIORITY: the proposal door that may carry a priority claim. A writer that names a priority seat
 *  (host-registry.yaml proposals.priority_from · DIRECTOR · OP) is checked here against the els server's seat for the calling pane —
 *  the proposal row records byConfirmed true only when they match, false otherwise; any other writer is not asked. The check lives in
 *  the write path, never in the write: a HostWrite carrying `byConfirmed` (or writeHost) gets no priority. The seat is asked of the
 *  els server over this process's own pane credentials (src/els/confirmed-pane-seat.ts) — no caller port replaces it. */
export async function writeHostConfirmed(w: HostWrite, deps: WriteDeps = {}): Promise<HostWritePlan> {
  let list: readonly string[] | null = null;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  try { list = (require('./host-proposals.js') as typeof import('./host-proposals.js')).tryProposalPolicy()?.priorityFrom ?? null; } catch { list = null; }
  const claim = norm(w.by).toUpperCase();
  let confirmed: boolean | undefined;
  if (list && list.some(s => s.toUpperCase() === claim)) {
    const { resolveServerConfirmedSeat } = await import('../els/confirmed-pane-seat.js');
    const seat = await resolveServerConfirmedSeat().catch(() => undefined);
    confirmed = (seat ?? '').trim().toUpperCase() === claim;
  }
  return applyHostWrite(w, deps, undefined, confirmed);
}

/** Temporarily remove an office clone from placement without changing its measured health.
 * Both transitions are conditional under the ledger lock; another writer's retirement or
 * registration must never be undone by this operation. */
export function setOfficeResetHold(host: string, by: string, reason: string, held: boolean, deps: WriteDeps = {}): void {
  let matched = false;
  const plan = applyHostWrite({ op: held ? 'retire' : 'add', host, by, reason }, {
    ...deps,
    guard: (row, lastReason) => (matched = !!row?.registered && row.kind === 'vm' &&
      (held ? row.state === 'active' || (row.state === 'retired' && lastReason === reason) : row.state === 'retired' && lastReason === reason) &&
      (deps.guard?.(row, lastReason) ?? true)),
  }, undefined, undefined, false, true);
  if (plan.result !== 'applied' && !(matched && held && plan.result === 'noop' && plan.after?.state === 'retired'))
    throw Error(`Office reset hold refused: ${plan.why}`);
}

/** Mirror the service lease into the registry under the same lock as ordinary host writes. */
export function writeServiceHost(host: string, provider: string, active: boolean, leaseId: string, deps: WriteDeps): void {
  const plan = applyHostWrite({
    op: active ? 'add' : 'retire', host, kind: 'vm', by: 'loop:guardian',
    reason: `service lease ${leaseId} ${active ? 'active' : 'stopped'}`,
    addTags: active ? ['role:service', `cloud:${provider}`] : undefined,
  }, deps, provider);
  if (plan.result === 'refused' || plan.result === 'proposed') throw new Error(plan.why);
}

function applyHostWrite(w: HostWrite, deps: WriteDeps, serviceProvider?: string, confirmed?: boolean, preserveLegacyHealth = false, preserveRetiredHealth = false): HostWritePlan {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const r = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const wr = require('./world-registry.js') as typeof import('./world-registry.js');
  const now = deps.now ?? new Date();
  const path = deps.ledgerPath ?? r.resourceLedgerPath();
  const schema = deps.schema ?? loadHostTagSchema();
  // The lease lock spans the registry commit: an issuer cannot pass the old policy during retirement.
  const leases = !preserveRetiredHealth && (w.op === 'retire' || w.op === 'rm') ? require('../secret/static-lease.js') as typeof import('../secret/static-lease.js') : undefined;
  const releaseLeases = leases?.lockStaticLeases(deps.leaseDeps);
  try {
  // Fold the large prefix outside the lock; only concurrent tail rows are folded under it.
  let plan = null as HostWritePlan | null;
  let leasePending = false;
  let cleanupReady = false;
  r.recordWorldEventsWith(path, events => ({
    fold: wr.foldWorldInto(wr.emptyWorldFold(), events),
    relevant: deps.proposalSafety ? events : events.filter(e => e.event === 'world-host-proposal' || e.event === 'world-host-cognition'
      || (e.event === 'world-actor' && (e.actor.id === `host:${w.host}` || e.actor.id === `vm:${w.host}`))),
  }), (prepared, tail) => {
    wr.foldWorldInto(prepared.fold, tail);
    const events = prepared.relevant.concat(tail);
    const actors = wr.finishWorld(prepared.fold, now).actors;
    const current = hostRowOf(actors, w.host);
    const marker = deps.proposalKey ? `${deps.proposalKey}:written` : null;
    if (marker && events.some(e => e.event === 'world-host-cognition' && e.changeKey === marker)) {
      plan = { result: 'noop', why: `${w.host} proposal was already applied`, before: current, after: current, events: [] };
      return [];
    }
    const reason = actors.find(a => current && a.id === hostActorId(current.kind, w.host))?.meta?.registryReason;
    if (deps.guard && !deps.guard(current, typeof reason === 'string' ? reason : null)) {
      plan = { result: 'noop', why: 'Registry changed since observation', before: current, after: current, events: [] };
      return [];
    }
    if (serviceProvider && w.op === 'retire' && (!current?.registered || current.state !== 'active' || !current.tags.includes('role:service'))) {
      plan = { result: 'noop', why: `${w.host} has no registered service row`, before: current, after: current, events: [] };
      // A stop may have committed before remote revocation failed or the process stopped. Retry only this provider's service row.
      if (leases && current?.registered && current.state !== 'active' && current.tags.includes('role:service')) {
        if (current.kind !== 'vm' || !current.tags.includes(`cloud:${serviceProvider}`)
            || current.tags.some(tag => tag.startsWith('cloud:') && tag !== `cloud:${serviceProvider}`)) {
          throw new Error(`${w.host} is not confirmed as this provider's service host`);
        }
        leases.removeRetiredHostStaticLeases(w.host, deps.leaseDeps);
        cleanupReady = true;
      }
      return [];
    }
    if (serviceProvider && current && (current.kind !== 'vm'
      || current.tags.some(tag => tag.startsWith('cloud:') && tag !== `cloud:${serviceProvider}`))) {
      throw new Error(`${w.host} is already registered to another machine or provider`);
    }
    const write = serviceProvider && w.op === 'add' && current?.registered && current.state !== 'active'
      ? { ...w, op: 'restore' as const }
      : w;
    // A first role tag change must fold file-only roles into the same locked write.
    // An explicit ledger list, even [], is an earlier decision and must never be restored.
    let roleBase = current;
    if (current?.registered && current.roles === undefined && !current.tags.some(t => t.startsWith('role:')) &&
        write.roles === undefined && [...(write.removeTags ?? []), ...(write.addTags ?? [])].some(t => t.startsWith('role:'))) {
      const facts = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
      const policy = facts.readPolicyFile(deps.policyFile);
      if (policy.warning) throw new Error(`host role policy unreadable: ${policy.warning}`);
      const fileRoles = policy.policy?.hosts?.[w.host]?.roles;
      if (fileRoles !== undefined) {
        if (!Array.isArray(fileRoles) || fileRoles.some(role => typeof role !== 'string' || !(HOST_ROLES as readonly string[]).includes(role)))
          throw new Error(`host role policy invalid for ${w.host}`);
        roleBase = { ...current, roles: fileRoles };
      }
    }
    plan = planHostWrite(roleBase, write, schema, now.toISOString(), write.health !== undefined ? healthReasonOf(events, w.host) : null, confirmed, preserveLegacyHealth, preserveRetiredHealth);
    if (roleBase !== current && plan.result === 'noop' && plan.after?.roles) {
      plan = planHostWrite(current, { ...write, roles: plan.after.roles }, schema, now.toISOString(), null, confirmed, preserveLegacyHealth);
    }
    if (deps.proposalSafety && current && plan.result === 'applied' && plan.after) {
      const after = plan.after;
      const beforeTags = effectiveTags(current.tags, [], schema);
      const afterTags = effectiveTags(after.tags, [], schema);
      const unavailable = after.state !== 'active' || (current.health === 'ready' && after.health !== 'ready');
      const gone = beforeTags.filter(t => t.startsWith('role:') && (unavailable || !afterTags.includes(t)));
      // Use the same purpose-to-role mapping as placement, including explicit eligibility overrides.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const route = require('../kit/resource-facts/route.js') as typeof import('../kit/resource-facts/route.js');
      const serves = (row: HostRow, purpose: typeof route.ROUTE_PURPOSES[number]): boolean => {
        if (row.state !== 'active') return false;
        const cap = row.guardian.capacity as Record<string, unknown> | undefined;
        if (cap?.[`eligible.${purpose}`] === 0) return false;
        if (cap?.[`eligible.${purpose}`] === 1) return true;
        const tags = effectiveTags(row.tags, [], schema);
        const selected = schema.purposeTags[purpose];
        return selected ? tags.includes(selected) : route.servesPurpose(tags.filter(t => t.startsWith('role:')).map(t => t.slice(5)), purpose);
      };
      const lostPurposes = route.ROUTE_PURPOSES.filter(purpose => serves(current, purpose) && (unavailable || !serves(after, purpose)));
      const takesOut = gone.length > 0 || lostPurposes.length > 0 || (current.state === 'active' && after.state !== 'active')
        || (current.health === 'ready' && after.health !== 'ready');
      if (takesOut) {
        const work = [
          ...r.activeResourceLeases(events).filter(l => l.host === w.host).map(l => l.id),
          ...r.guardianHostLeaseRecords(events).filter(l => l.state === 'active' && l.request.host === w.host).map(l => l.leaseId),
          ...r.slotLeaseRecords(events).filter(l => l.state === 'active' && l.host === w.host).map(l => l.leaseId),
        ];
        const rows = wr.foldWorld(events, now).actors.filter(a => (a.kind === 'host' || a.kind === 'vm') && a.host && a.host !== w.host)
          .map(a => hostRowOf([a], a.host!)).filter((row): row is HostRow => !!row && row.registered && row.state === 'active' && row.health === 'ready');
        const missing = gone.find(tag => !rows.some(row => effectiveTags(row.tags, [], schema).includes(tag)));
        const missingPurpose = lostPurposes.find(purpose => !rows.some(row => serves(row, purpose)));
        const why = work.length ? `${w.host} has active work: ${work.join(', ')}`
          : missing ? `${w.host} is the last server for ${missing}`
          : missingPurpose ? `${w.host} is the last server for ${missingPurpose}` : null;
        if (why) plan = { result: 'refused', why, before: current, after: current, events: [] };
      }
    }
    // GUARDIAN-OP-ANSWER-NOT-APPLIED: a non-applied row equal to one written within proposals.dedupe_min appends nothing
    // (12-11: one standing refusal re-appended ~680×/day and buried the proposals GUARDIAN must answer).
    const ev = plan.events[0];
    if ((plan.result === 'proposed' || plan.result === 'refused') && ev?.event === 'world-host-proposal') {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const hp = require('./host-proposals.js') as typeof import('./host-proposals.js');
      const pol = hp.tryProposalPolicy();
      const prev = pol ? hp.repeatOf(events, ev, pol.dedupeMin) : null;
      if (prev) { plan = { ...plan, why: `${plan.why} (folded — same row at ${prev.at})`, events: [] }; return []; }
      // The queue key contains the timestamp. Give distinct proposals created in the same millisecond distinct keys.
      if (plan.result === 'proposed') {
        let at = Date.parse(ev.at);
        const occupied = new Set(events.filter(e => e.event === 'world-host-proposal' && e.by === ev.by && e.host === ev.host && e.op === ev.op).map(e => e.at));
        while (occupied.has(new Date(at).toISOString())) at++;
        if (at !== Date.parse(ev.at)) plan = { ...plan, events: [{ ...ev, at: new Date(at).toISOString() }] };
      }
    }
    if (leases && (plan.result === 'applied' || plan.result === 'noop') && plan.after && plan.after.state !== 'active') {
      leases.removeRetiredHostStaticLeases(w.host, deps.leaseDeps);
      cleanupReady = true;
    }
    if (marker && (plan.result === 'applied' || plan.result === 'noop')) {
      return [...plan.events, { event: 'world-host-cognition' as const, at: now.toISOString(), by: w.by, host: w.host,
        changeKey: marker, cognition: `proposal write ${marker}`, action: 'write recorded', result: 'acted' as const }];
    }
    return plan.events;
  });
  if (!plan) throw new Error('host registry: the ledger lock was refused (test-to-production guard?)');
  if (cleanupReady && leases) leasePending = leases.finishRetiredHostStaticLeases(w.host, deps.leaseDeps);
  const done: HostWritePlan = plan;
  try { // observe: one logs.db row per registry write (applied · noop · proposed · refused)
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require('../debug/log.js') as typeof import('../debug/log.js')).debug.log('host-registry', done.result, { op: w.op, host: w.host, by: w.by, why: done.why, leasePending }, { level: done.result === 'refused' || leasePending ? 'warn' : 'info' });
  } catch { /* observation never breaks a write */ }
  if (leasePending) throw new Error(`host ${w.host} retired; static lease revocation pending`);
  return done;
  } finally { releaseLeases?.(); }
}

/** Proposal / refusal rows (newest first) — what GUARDIAN reviews. */
export function hostProposals(events: readonly { event: string }[], host?: string): WorldHostProposalEvent[] {
  return (events.filter(e => e.event === 'world-host-proposal') as WorldHostProposalEvent[]).filter(e => !host || e.host === host).reverse();
}

// ── reconcile (GUARDIAN · cloud reality) ──
export interface CloudInstance { readonly provider: string; readonly id: string; readonly name: string; readonly state: string; readonly spot?: boolean }
export type DriftKind = 'cloud-unregistered' | 'registry-missing' | 'retired-still-running' | 'cloud-tag-missing' | 'billing-tag-missing';
export interface Drift {
  readonly kind: DriftKind;
  readonly host: string;
  readonly provider: string;
  readonly detail: string;
  /** The registry write that heals it (GUARDIAN applies it when `safe`; otherwise it is recorded as a proposal). */
  readonly heal: Omit<HostWrite, 'by'>;
  readonly safe: boolean;
  /** retired-still-running: the estimated cost per day it keeps billing (YAML reconcile.remnant_usd_per_day). */
  readonly costUsdPerDay?: number;
}

/** Pure: the registry host a cloud instance is (exact name · `cloud-name:` tag · name minus a declared prefix), or null. */
export function registryHostFor(inst: CloudInstance, allHosts: readonly Pick<HostFact, 'host' | 'tags'>[], schema: HostTagSchema): string | null {
  // A row that names its cloud only matches an instance of that cloud (same name in aws and gcp are two machines).
  const hosts = allHosts.filter(h => { const c = (h.tags ?? []).find(t => t.startsWith('cloud:'))?.slice(6); return !c || c === inst.provider; });
  for (const h of hosts) if ((h.tags ?? []).includes(`cloud-name:${inst.name}`)) return h.host;
  for (const h of hosts) if (h.host === inst.name) return h.host;
  for (const p of schema.reconcile.namePrefixes) if (inst.name.startsWith(p)) { const n = inst.name.slice(p.length); const h = hosts.find(x => x.host === n); if (h) return h.host; }
  return null;
}
const cloudTagOf = (h: Pick<HostFact, 'tags'>): string | null => (h.tags ?? []).find(t => t.startsWith('cloud:'))?.slice(6) ?? null;

/** Pure: registry (active ⊕ retired) vs the provider census → drift rows. Only measured providers are judged. */
export function detectDrift(input: {
  active: readonly HostFact[]; retired: readonly HostFact[]; instances: readonly CloudInstance[]; measured: readonly string[]; schema: HostTagSchema;
}): Drift[] {
  const { schema } = input;
  const all = [...input.active, ...input.retired];
  // A provider may name a stopped-but-existing VM differently (GCP TERMINATED) — present_states_by_provider adds those states.
  const isPresent = (i: CloudInstance): boolean => {
    const st = i.state.toLowerCase();
    return schema.reconcile.presentStates.includes(st) || (schema.reconcile.presentStatesByProvider?.[i.provider] ?? []).includes(st);
  };
  const present = input.instances.filter(i => isPresent(i) && !schema.reconcile.ignoreNames.includes(i.name));
  const out: Drift[] = [];
  const matched = new Set<string>();
  const untaggedHits = new Map<string, CloudInstance[]>(), spotHits = new Map<string, CloudInstance[]>();
  const billing = (i: CloudInstance): string[] => i.spot ? ['billing:spot'] : [];
  for (const inst of present) {
    const host = registryHostFor(inst, all, schema);
    if (host) {
      matched.add(`${inst.provider}:${host}`);
      // GUARDIAN-HOST-HEAL (12-17 the DR warm-standby VMs): a census instance matched an active row by name but the row carries no
      // `cloud:` tag (a temporary «retire protection» untag never put back) — such a row is never judged missing nor its power read.
      // Collected here, judged once per row after the loop (r1 must: one heal per row · ambiguous = proposal, never two cloud tags).
      const a = input.active.find(h => h.host === host);
      const prefixed = Object.keys(schema.reconcile.providerHostPrefixes ?? {}).some(pre => host.startsWith(pre)); // provider already named
      if (a && !cloudTagOf(a) && !a.hq && !prefixed) { const l = untaggedHits.get(host) ?? []; l.push(inst); untaggedHits.set(host, l); }
      // How a spot is billed stood only in the launcher's own list, and that entry goes when the machine is told to leave. While its work was
      // being saved (12-28: six machines, up to 13 hours) the ledger's row said nothing, and every reader took it for a fixed server.
      if (a && cloudTagOf(a) && !a.hq && inst.spot && !billingTier(a.tags)) spotHits.set(host, [...(spotHits.get(host) ?? []), inst]);
      const r = input.retired.find(h => h.host === host);
      if (r) out.push({ kind: 'retired-still-running', host, provider: inst.provider, detail: `${inst.name} (${inst.id}) is ${inst.state} in ${inst.provider} but the registry says ${r.state ?? 'retired'} — it still bills`,
        heal: { op: 'restore', host, reason: `reconcile: ${inst.name} ${inst.state} in ${inst.provider}` }, safe: false,
        costUsdPerDay: schema.reconcile.remnantUsdPerDay[inst.provider] ?? schema.reconcile.remnantUsdPerDay.default ?? 0 });
      continue;
    }
    const name = schema.reconcile.namePrefixes.reduce((n, p) => (n.startsWith(p) ? n.slice(p.length) : n), inst.name);
    // A registry row of the same name in another cloud is a different machine: never merge it by an add — a proposal names the clash.
    const clash = all.find(h => h.host === name);
    if (clash) {
      out.push({ kind: 'cloud-unregistered', host: name, provider: inst.provider, detail: `${inst.name} (${inst.id}) is ${inst.state} in ${inst.provider} but registry row ${name} is ${cloudTagOf(clash) ? `cloud:${cloudTagOf(clash)}` : 'another machine'} — name clash, register it under its own name`,
        heal: { op: 'add', host: `${name}-${inst.provider}`, kind: 'vm', addTags: [`cloud:${inst.provider}`, `cloud-name:${inst.name}`, ...billing(inst)], reason: `reconcile: ${inst.provider} ${inst.name} (${inst.id}) clashes with ${name}` },
        safe: false });
      continue;
    }
    out.push({ kind: 'cloud-unregistered', host: name, provider: inst.provider, detail: `${inst.name} (${inst.id}) is ${inst.state} in ${inst.provider} and not in the registry`,
      heal: { op: 'add', host: name, kind: 'vm', addTags: [`cloud:${inst.provider}`, ...(name !== inst.name ? [`cloud-name:${inst.name}`] : []), ...billing(inst)], reason: `reconcile: ${inst.provider} ${inst.name} (${inst.id}) ${inst.state}` },
      safe: true });
  }
  // the tag heal is safe only when exactly one instance of one provider names the row and the row is not declared owned hardware —
  // two providers (or two instances) naming one row, or a `billing:owned` machine sharing a VM's name, is a proposal for GUARDIAN / the CEO
  for (const [host, hits] of untaggedHits) {
    const providers = [...new Set(hits.map(i => i.provider))].sort();
    const owned = (input.active.find(h => h.host === host)?.tags ?? []).includes('billing:owned');
    const safe = hits.length === 1 && !owned;
    const inst = hits[0]!;
    out.push({ kind: 'cloud-tag-missing', host, provider: providers.join('+'),
      detail: `registry row ${host} has no cloud tag but ${hits.map(i => `${i.provider} ${i.name} (${i.id}) ${i.state}`).join(' · ')} — its power and presence were never judged${safe ? '' : owned ? ' — billing:owned row: not tagged automatically' : ` — ${hits.length} instances name it: not tagged automatically`}`,
      heal: { op: 'tag', host, addTags: [`cloud:${inst.provider}`], reason: `reconcile: ${inst.name} ${inst.state} in ${inst.provider} — cloud tag restored` }, safe });
  }
  for (const [host, hits] of spotHits) {
    const inst = hits[0]!;
    out.push({ kind: 'billing-tag-missing', host, provider: inst.provider, detail: `registry row ${host} does not say how it is billed; ${hits.map(i => `${i.provider} ${i.name} (${i.id})`).join(' · ')} is a spot`,
      heal: { op: 'tag', host, addTags: ['billing:spot'], reason: `reconcile: ${inst.name} is a spot in ${inst.provider}` }, safe: hits.length === 1 });
  }
  const complete = schema.reconcile.providers.length > 0 && schema.reconcile.providers.every(p => input.measured.includes(p));
  for (const h of input.active) {
    const tagged = cloudTagOf(h);
    // A row with no cloud tag: its provider from the declared host-name prefix (spot rows) · else a paid preemptible row is
    // judged against every provider, only when all of them were measured. Neither = never called missing.
    const byName = tagged ? null : Object.entries(schema.reconcile.providerHostPrefixes ?? {}).find(([pre]) => h.host.startsWith(pre))?.[1] ?? null;
    const untaggedSpot = !tagged && !byName && h.paid && h.preemptible === true && complete;
    if (!tagged && !byName && !untaggedSpot) continue;
    const prov = tagged ?? byName;
    if (prov ? !input.measured.includes(prov) || matched.has(`${prov}:${h.host}`) || present.some(i => i.provider === prov && registryHostFor(i, [h], schema) === h.host)
      : input.instances.some(i => registryHostFor(i, [h], schema) === h.host)) continue;
    const p = prov ?? 'unknown';
    // A host that still answers (route health healthy) or is the HQ is a naming drift, never a dead VM: alert, do not retire.
    const safe = !h.hq && h.health !== 'healthy';
    out.push({ kind: 'registry-missing', host: h.host, provider: p, detail: `registry row ${h.host} ${prov ? `(${tagged ? 'cloud' : 'name'}:${p}) has no instance in ${p}` : 'has no instance in any measured provider'}${safe ? '' : ` — not retired automatically (${h.hq ? 'HQ' : 'still healthy'})`}`,
      heal: { op: 'retire', host: h.host, reason: `reconcile: no ${prov ?? 'measured provider'} instance for ${h.host}` }, safe });
  }
  return out;
}

export interface ReconcileReport {
  readonly at: string;
  readonly measured: string[];
  readonly unavailable: string[];
  readonly matches?: { host: string; provider: string; id: string; name?: string; state: string }[];
  readonly drift: Drift[];
  readonly applied: Array<{ host: string; kind: DriftKind; result: string; why: string }>;
  readonly proposed: Array<{ host: string; kind: DriftKind }>;
  readonly escalations: string[];
  /** Escalations whose delivery failed (the graph fails the run so the next tick retries). */
  readonly escalationFailures: string[];
  /** HOST-CHANGE-RECORD: power drift (started · stopped · deleted) against the last change row / meter row, the rows recorded and
   *  GUARDIAN's reaction to them (src/resource-ledger/host-change.ts) · null = not run (an injected sim census). */
  readonly power?: import('./host-change.js').PowerReport | null;
}

export interface ReconcileDeps {
  readonly census?: () => Promise<CloudCensus>;
  readonly facts?: () => { active: HostFact[]; retired: HostFact[] };
  readonly write?: (w: HostWrite) => HostWritePlan;
  /** Deliver one escalation · return false when the delivery failed (reported, and the reconcile run fails). */
  readonly escalate?: (body: string) => boolean | void;
  readonly schema?: HostTagSchema;
  readonly now?: Date;
  /** Apply the safe heals (the graph does) · false = report only. */
  readonly apply?: boolean;
  readonly by?: string;
  /** Was the same (host · op) proposed within the last day? (dedupe — a standing drift writes and escalates once a day). */
  readonly recentlyProposed?: (host: string, op: string) => boolean;
  /** HOST-CHANGE-RECORD power reconcile over the same census · default: live only when census and write are live too · false = off. */
  readonly power?: import('./host-change.js').PowerReconcileDeps | false;
}

export interface CloudCensus { instances: CloudInstance[]; measured: string[]; unavailable: string[] }

/** The live read-only census of the reconcile providers (aws ec2 describe-instances · gcloud compute instances list). */
export async function liveCloudCensus(schema: HostTagSchema): Promise<CloudCensus> {
  const { cloudHostInventory } = await import('../fleet/cloud-host-inventory.js');
  const snap = await cloudHostInventory();
  const want = new Set(schema.reconcile.providers);
  return {
    instances: snap.hosts.filter(h => want.has(h.provider)).map(h => ({ provider: h.provider, id: h.id, name: h.name, state: h.state, ...(h.spot ? { spot: true } : {}) })),
    measured: snap.providers.filter(p => p.status === 'measured' && want.has(p.provider)).map(p => p.provider),
    unavailable: snap.providers.filter(p => p.status !== 'measured' && want.has(p.provider)).map(p => p.provider),
  };
}

/** The live registry rows (active ⊕ retired) as resource-facts folds them. */
export function liveRegistryFacts(now: Date): { active: HostFact[]; retired: HostFact[] } {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const rf = require('../kit/resource-facts/facts.js') as typeof import('../kit/resource-facts/facts.js');
  rf.resetResourceFactsCache();
  const f = rf.resourceFacts({ now, allowFallback: false });
  return { active: [...f.hosts], retired: [...(f.retiredHosts ?? [])] };
}

const DAY_MS = 24 * 3600_000;
function liveRecentlyProposed(now: Date): (host: string, op: string) => boolean {
  let rows: WorldHostProposalEvent[] | null = null;
  return (host, op) => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      rows ??= hostProposals((require('./resource-ledger.js') as typeof import('./resource-ledger.js')).readResourceLedger());
      return rows.some(e => e.host === host && e.op === op && now.getTime() - Date.parse(e.at) < DAY_MS);
    } catch { return false; }
  };
}

/** GUARDIAN's reconcile: census → drift → safe heals applied as loop:guardian, the rest proposed, a failed act escalated. */
export async function reconcileClouds(deps: ReconcileDeps = {}): Promise<ReconcileReport> {
  const schema = deps.schema ?? loadHostTagSchema();
  const now = deps.now ?? new Date();
  const by = deps.by ?? 'loop:guardian';
  const census = deps.census ?? (() => liveCloudCensus(schema));
  const facts = deps.facts ?? (() => liveRegistryFacts(now));
  const write = deps.write ?? ((w: HostWrite) => writeHost(w, { now, schema }));
  const recent = deps.recentlyProposed ?? (deps.write ? () => false : liveRecentlyProposed(now));
  // The clouds take a while to answer. A machine that was entered meanwhile is not in their answer and is not missing: only one that was there
  // before they were asked can be (12-23: machines minutes old were set aside while they were being prepared).
  const asked = new Set(facts().active.map(h => h.host));
  const c = await census();
  const f = facts();
  const drift = detectDrift({ active: f.active, retired: f.retired, instances: c.instances, measured: c.measured, schema })
    .filter(d => d.kind !== 'registry-missing' || asked.has(d.host));
  const applied: ReconcileReport['applied'] = []; const proposed: ReconcileReport['proposed'] = []; const escalations: string[] = [];
  const pending: { d: Drift; escalation: string | null }[] = [];
  for (const d of drift) {
    if (deps.apply && d.safe) {
      const plan = write({ ...d.heal, by });
      applied.push({ host: d.host, kind: d.kind, result: plan.result, why: plan.why });
      if (plan.result === 'refused' || plan.result === 'proposed') escalations.push(`[수호자 · CROWN 검토 요청] host registry self-heal failed — ${d.kind} ${d.host}: ${d.detail} · ${plan.why}`);
    } else {
      // Not safe to act alone: a proposal row GUARDIAN / the CEO reviews (by a non-writer name so it always lands as a proposal) — once a day.
      proposed.push({ host: d.host, kind: d.kind });
      if (recent(d.host, d.heal.op)) continue;
      pending.push({ d, escalation: d.kind === 'retired-still-running' ? `[수호자 · CROWN 검토 요청] ${d.detail} — stop/delete is a CROWN decision (no cloud deletes from reconcile)` : null });
    }
  }
  const escalationFailures: string[] = [];
  const deliver = (e: string): boolean => {
    if (!deps.apply || !deps.escalate) return true;
    let ok: boolean | void = false;
    try { ok = deps.escalate(e); } catch { ok = false; }
    if (ok === false) { escalationFailures.push(e); return false; }
    return true;
  };
  for (const e of escalations) deliver(e);
  // The proposal row is the once-a-day dedupe mark, so it is written only after its escalation was delivered —
  // an undelivered escalation leaves no mark and the next run retries it.
  for (const { d, escalation } of pending) {
    if (escalation) { escalations.push(escalation); if (!deliver(escalation)) continue; }
    if (deps.apply) write({ ...d.heal, by: `reconcile-proposal(${by})` });
  }
  // HOST-CHANGE-RECORD: the same census judges power (a console stop · a cloud-vm.sh meter row) — after the registry heals above.
  const powerDeps = deps.power === undefined ? (deps.census || deps.write ? false : {}) : deps.power;
  let power: ReconcileReport['power'] = null;
  if (powerDeps !== false) {
    const hc = await import('./host-change.js');
    power = await hc.reconcilePower({ instances: c.instances, measured: c.measured }, schema, { apply: !!deps.apply, now, rows: () => [...f.active, ...f.retired], ...powerDeps });
  }
  const matches = c.instances.flatMap(i => {
    const host = registryHostFor(i, [...f.active, ...f.retired], schema);
    return host && !schema.reconcile.ignoreNames.includes(i.name) ? [{ host, provider: i.provider, id: i.id, name: i.name, state: i.state }] : [];
  });
  return { at: now.toISOString(), matches, measured: c.measured, unavailable: c.unavailable, drift, applied, proposed, escalations, escalationFailures, power };
}
