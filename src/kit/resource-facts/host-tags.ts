// HOSTS-FROM-REGISTRY-TAGS (0.4.6 P0 · 대표 12-05 15:43) — the host registry's tag schema and selectors.
// S: hosts were chosen from fixed lists (a cron line with five host names · a land-train env · a release graph naming one
//    absorb VM). Deleting one VM (aws1, 12-05 15:33) meant hand-editing every list — and the ones nobody found kept failing.
// C: the world registry already held every host with legacy roles, but no tag said «codex mirror target», «test shard»,
//    «release absorb», so consumers kept their own lists.
// Q: how does a consumer say «the hosts that do X» once, so a retire in the registry moves every consumer at the same time?
// A: tags `<axis>:<value>` declared in graphs/policies/host-registry.yaml (axes · implications · topics), stored per host in
//    the nexus world registry (GUARDIAN writes) and read through `selectHosts(selector)`. A selector is space-separated
//    terms (AND); a term may hold `a | b` (OR). `state:active` and `health:ready` are implied unless the selector names them.
// 세 얼굴: 관측 = `eln world host ls --tag <sel>` (each host with its effective tags · state · health) · 판단 근거 = the YAML
//          schema ⊕ the registry row · 수복과 인계 = an unknown tag is refused at write (validation), a retired host leaves every
//          selector at once, a consumer that finds no host says so (its own outcome line), never falls back to a list.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { HOST_ROLES, type HostHealth, type HostFact } from './types.js';

export const REGISTRY_STATES = ['active', 'retired', 'removed'] as const;
export type RegistryState = typeof REGISTRY_STATES[number];
export const REGISTRY_HEALTH = ['ready', 'degraded', 'down', 'standby', 'sanitizing', 'onboarding', 'retired'] as const;
export type RegistryHealth = typeof REGISTRY_HEALTH[number];

/** GUARDIAN-GCP-SA: which GCP projects the census reads, as which service account, through which caller accounts. */
export interface GcpCensusDoor { readonly projects: readonly string[]; readonly impersonate: string | null; readonly callers: readonly string[] }

export interface HostTagSchema {
  readonly writers: readonly string[];
  readonly guardianWriters: readonly string[];
  readonly guardianOnlyFields: readonly string[];
  readonly states: readonly string[];
  readonly health: readonly string[];
  readonly defaultSelectorHealth: string;
  readonly healthToRoute: Readonly<Record<string, HostHealth>>;
  readonly routeToHealth: Readonly<Record<string, string>>;
  readonly capacityFields: readonly string[];
  /** GUARDIAN-CAPACITY-KNOBS-IN-LEDGER: knob name → allowed range (`per_purpose` = written as `<name>.<route purpose>`) · the values
   *  live in the registry row (meta.capacity) · optional so hand-built schemas (tests · sims) stay valid. */
  readonly capacityKnobs?: Readonly<Record<string, CapacityKnobRule>>;
  /** HOST-POOL-SEPARATION-LEDGER: the host pools (gate · implementation …) in ledger order · optional so hand-built schemas stay valid. */
  readonly hostPools?: readonly HostPoolRule[];
  readonly axes: Readonly<Record<string, { values?: readonly string[]; pattern?: RegExp }>>;
  readonly implies: Readonly<Record<string, readonly string[]>>;
  readonly purposeTags: Readonly<Record<string, string>>;
  readonly topics: Readonly<Record<string, { select: string; consumer: string; effect: string; params: Readonly<Record<string, unknown>> }>>;
  readonly reconcile: { readonly providers: readonly string[]; readonly presentStates: readonly string[]; readonly presentStatesByProvider?: Readonly<Record<string, readonly string[]>>; readonly ignoreNames: readonly string[]; readonly namePrefixes: readonly string[]; readonly escalateTo: string;
    /** host-name prefix → provider for registry rows with no `cloud:` tag (spot rows) — judged «missing» only against that provider. */
    readonly providerHostPrefixes: Readonly<Record<string, string>>;
    /** a still-billing retired VM's estimated cost per day by provider (`default` for the rest) — the remnant_cost KPI. */
    readonly remnantUsdPerDay: Readonly<Record<string, number>>;
    /** CLOUD-INVENTORY-RECONCILE: every provider the full census must measure · the cloud-only deadline · the cost table cadence. */
    readonly inventory?: { readonly excluded?: Readonly<Record<string, string>>; readonly providers: readonly string[]; readonly cloudOnlyDeadlineMin: number; readonly costReportEveryH: number };
    /** GUARDIAN-GCP-SA: the GCP census door — projects read as GUARDIAN's own SA (`{project}` in impersonate) through the callers in order. */
    readonly gcpCensus?: GcpCensusDoor };
}

/** One host pool row: its members carry `tag` · a member over `loadMax` (load1 / cores) is overloaded · `minHosts` a lender keeps. */
export interface HostPoolRule { readonly id: string; readonly tag: string; readonly loadMax: number; readonly minHosts: number; readonly returnLoad: number; readonly returnAfterMin: number;
  /** The longest wait after repeated overloads · absent = it doubles without an end. */
  readonly returnWaitMaxMin?: number;
  /** A host leaves the pool only after its load stayed over `loadMax` for this long, reading after reading · absent = at the first reading. */
  readonly overloadAfterMin?: number;
  /** A peak over `returnLoad` that ends within this time does not start the quiet interval again · absent = every reading does. */
  readonly returnPeakMaxMin?: number;
  /** A host split off for its load is back at the latest after this time, as soon as a reading is at or below `loadMax` · absent = no end. */
  readonly awayMaxMin?: number }

export interface CapacityKnobRule { readonly min: number; readonly max: number; readonly perPurpose: boolean; readonly integer?: boolean; readonly means: string }

const positive = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !(v > 0)) throw new Error(`host-registry policy: ${key} must be a number > 0`);
  return v;
};

export const hostRegistryPolicyPath = (repo = resolve(import.meta.dir, '../../..')): string => join(repo, 'graphs', 'policies', 'host-registry.yaml');

const strs = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw new Error(`host-registry policy: ${key} must be a string list`);
  return v as string[];
};
const rec = (v: unknown, key: string): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`host-registry policy: ${key} must be a mapping`);
  return v as Record<string, unknown>;
};

/** Strict parse (throws naming the bad key). */
export function parseHostTagSchema(text: string, path = hostRegistryPolicyPath()): HostTagSchema {
  const d = rec(parseYaml(text), 'document');
  // Legacy documents keep inline sections. A referenced section must have exactly one owner.
  for (const key of ['capacity_knobs', 'topics']) {
    const file = d[`${key}_file`];
    if (file === undefined) continue;
    if (key in d || typeof file !== 'string' || !/^[a-z0-9-]+\.yaml$/.test(file)) {
      throw new Error(`host-registry policy: invalid or conflicting ${key}_file`);
    }
    const part = rec(parseYaml(readFileSync(join(dirname(path), file), 'utf8')), file);
    d[key] = rec(part[key], `${file}.${key}`);
  }
  const axes: Record<string, { values?: readonly string[]; pattern?: RegExp }> = {};
  for (const [k, v] of Object.entries(rec(d.axes, 'axes'))) {
    const a = rec(v, `axes.${k}`);
    if (a.values !== undefined) axes[k] = { values: strs(a.values, `axes.${k}.values`) };
    else if (typeof a.pattern === 'string') axes[k] = { pattern: new RegExp(a.pattern, 'u') };
    else throw new Error(`host-registry policy: axes.${k} needs values or pattern`);
  }
  const implies: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(rec(d.implies ?? {}, 'implies'))) implies[k] = strs(v, `implies.${k}`);
  const purposeTags: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec(d.purpose_tags ?? {}, 'purpose_tags'))) { if (typeof v !== 'string') throw new Error(`host-registry policy: purpose_tags.${k} must be a tag`); purposeTags[k] = v; }
  const topics: Record<string, { select: string; consumer: string; effect: string; params: Record<string, unknown> }> = {};
  for (const [k, v] of Object.entries(rec(d.topics ?? {}, 'topics'))) {
    const t = rec(v, `topics.${k}`);
    if (typeof t.select !== 'string' || typeof t.consumer !== 'string' || typeof t.effect !== 'string') throw new Error(`host-registry policy: topics.${k} needs select · consumer · effect`);
    topics[k] = { select: t.select, consumer: t.consumer, effect: t.effect, params: t.params ? rec(t.params, `topics.${k}.params`) : {} };
  }
  const health = strs(d.health, 'health');
  const htr = rec(d.health_to_route, 'health_to_route') as Record<string, HostHealth>;
  for (const h of health) if (!htr[h]) throw new Error(`host-registry policy: health_to_route.${h} missing`);
  const r = rec(d.reconcile ?? {}, 'reconcile');
  return {
    writers: strs(d.writers, 'writers'),
    guardianWriters: strs(d.guardian_writers, 'guardian_writers'),
    guardianOnlyFields: strs(d.guardian_only_fields, 'guardian_only_fields'),
    states: strs(d.states, 'states'),
    health,
    defaultSelectorHealth: typeof d.default_selector_health === 'string' ? d.default_selector_health : 'ready',
    healthToRoute: htr,
    routeToHealth: rec(d.route_to_health, 'route_to_health') as Record<string, string>,
    capacityFields: strs(d.capacity_fields ?? [], 'capacity_fields'),
    capacityKnobs: Object.fromEntries(Object.entries(rec(d.capacity_knobs ?? {}, 'capacity_knobs')).map(([k, v]) => {
      const r = rec(v, `capacity_knobs.${k}`);
      if (typeof r.min !== 'number' || typeof r.max !== 'number' || !Number.isFinite(r.min) || !Number.isFinite(r.max) || r.min < 0 || r.max < r.min) {
        throw new Error(`host-registry policy: capacity_knobs.${k} needs numbers 0 ≤ min ≤ max`);
      }
      return [k, { min: r.min, max: r.max, perPurpose: r.per_purpose === true, integer: r.integer === true, means: typeof r.means === 'string' ? r.means : '' }];
    })),
    axes, implies, purposeTags, topics,
    ...(d.host_pools === undefined ? {} : { hostPools: parseHostPools(d.host_pools, axes) }),
    reconcile: {
      providers: strs(r.providers ?? [], 'reconcile.providers'),
      presentStates: strs(r.present_states ?? [], 'reconcile.present_states'),
      presentStatesByProvider: Object.fromEntries(Object.entries(rec(r.present_states_by_provider ?? {}, 'reconcile.present_states_by_provider')).map(([k, v]) => [k, strs(v, `reconcile.present_states_by_provider.${k}`)])),
      ignoreNames: strs(r.ignore_names ?? [], 'reconcile.ignore_names'),
      namePrefixes: strs(r.name_prefixes ?? [], 'reconcile.name_prefixes'),
      escalateTo: typeof r.escalate_to === 'string' ? r.escalate_to : 'CROWN',
      providerHostPrefixes: Object.fromEntries(Object.entries(rec(r.provider_host_prefixes ?? {}, 'reconcile.provider_host_prefixes')).map(([k, v]) => {
        if (typeof v !== 'string' || !v) throw new Error(`host-registry policy: reconcile.provider_host_prefixes.${k} must be a provider name`);
        return [k, v];
      })),
      remnantUsdPerDay: Object.fromEntries(Object.entries(rec(r.remnant_usd_per_day ?? {}, 'reconcile.remnant_usd_per_day')).map(([k, v]) => {
        if (typeof v !== 'number' || !(v >= 0)) throw new Error(`host-registry policy: reconcile.remnant_usd_per_day.${k} must be a number ≥ 0`);
        return [k, v];
      })),
      ...(r.inventory === undefined ? {} : (() => {
        const inv = rec(r.inventory, 'reconcile.inventory');
        return { inventory: {
          providers: strs(inv.providers, 'reconcile.inventory.providers'),
          excluded: Object.fromEntries(Object.entries(rec(inv.excluded ?? {}, 'reconcile.inventory.excluded')).map(([provider, reason]) => {
            if (typeof reason !== 'string' || !reason.trim()) throw new Error(`host-registry policy: census exclusion ${provider} needs a reason and owner`);
            return [provider, reason.trim()];
          })),
          cloudOnlyDeadlineMin: positive(inv.cloud_only_deadline_min, 'reconcile.inventory.cloud_only_deadline_min'),
          costReportEveryH: positive(inv.cost_report_every_h, 'reconcile.inventory.cost_report_every_h'),
        } };
      })()),
      ...(r.gcp_census === undefined ? {} : (() => {
        const g = rec(r.gcp_census, 'reconcile.gcp_census');
        const projects = strs(g.projects, 'reconcile.gcp_census.projects');
        if (!projects.length) throw new Error('host-registry policy: reconcile.gcp_census.projects must name a project');
        const imp = g.impersonate;
        if (imp !== undefined && imp !== null && (typeof imp !== 'string' || !/^[\w.{}-]+@[\w.{}-]+$/.test(imp))) throw new Error('host-registry policy: reconcile.gcp_census.impersonate must be a service account email');
        return { gcpCensus: { projects, impersonate: typeof imp === 'string' ? imp : null, callers: strs(g.callers ?? [], 'reconcile.gcp_census.callers') } };
      })()),
    },
  };
}

function parseHostPools(v: unknown, axes: HostTagSchema['axes']): HostPoolRule[] {
  const pools = Object.entries(rec(v, 'host_pools')).map(([id, raw]) => {
    const r = rec(raw, `host_pools.${id}`);
    if (typeof r.tag !== 'string') throw new Error(`host-registry policy: host_pools.${id}.tag must be a tag`);
    const bad = tagError(r.tag, { axes } as HostTagSchema);
    if (bad) throw new Error(`host-registry policy: host_pools.${id}.tag ${bad}`);
    const minHosts = r.min_hosts ?? 0;
    if (typeof minHosts !== 'number' || !Number.isInteger(minHosts) || minHosts < 0) throw new Error(`host-registry policy: host_pools.${id}.min_hosts must be an integer ≥ 0`);
    const loadMax = positive(r.load_max, `host_pools.${id}.load_max`);
    const returnLoad = positive(r.return_load, `host_pools.${id}.return_load`);
    const returnAfterMin = positive(r.return_after_min, `host_pools.${id}.return_after_min`);
    const returnWaitMaxMin = r.return_wait_max_min === undefined ? undefined : positive(r.return_wait_max_min, `host_pools.${id}.return_wait_max_min`);
    if (returnWaitMaxMin !== undefined && returnWaitMaxMin < returnAfterMin) throw new Error(`host-registry policy: host_pools.${id}.return_wait_max_min must be at least return_after_min`);
    const optional = (key: string): number | undefined => r[key] === undefined ? undefined : positive(r[key], `host_pools.${id}.${key}`);
    const overloadAfterMin = optional('overload_after_min'), returnPeakMaxMin = optional('return_peak_max_min'), awayMaxMin = optional('away_max_min');
    if (returnLoad >= loadMax) throw new Error(`host-registry policy: host_pools.${id}.return_load must be below load_max`);
    return { id, tag: r.tag, loadMax, minHosts, returnLoad, returnAfterMin, ...(returnWaitMaxMin === undefined ? {} : { returnWaitMaxMin }),
      ...(overloadAfterMin === undefined ? {} : { overloadAfterMin }), ...(returnPeakMaxMin === undefined ? {} : { returnPeakMaxMin }), ...(awayMaxMin === undefined ? {} : { awayMaxMin }) };
  });
  if (pools.length < 2 || new Set(pools.map(p => p.tag)).size !== pools.length) throw new Error('host-registry policy: host_pools needs at least two pools with distinct tags');
  return pools;
}

let cached: { path: string; schema: HostTagSchema } | null = null;
/** The schema (cached per path). Throws when the file is unreadable/invalid — the caller decides how to fail. */
export function loadHostTagSchema(path = hostRegistryPolicyPath()): HostTagSchema {
  if (cached && cached.path === path) return cached.schema;
  const schema = parseHostTagSchema(readFileSync(path, 'utf8'), path);
  cached = { path, schema };
  return schema;
}
/** Never throws: the schema or null (consumers that only need implications fall back to legacy roles). */
export function tryHostTagSchema(): HostTagSchema | null { try { return loadHostTagSchema(); } catch { return null; } }
export function resetHostTagSchemaCache(): void { cached = null; }

/** Pure: is one tag valid under the schema? null = valid, else why not. */
export function tagError(tag: string, schema: HostTagSchema): string | null {
  const i = tag.indexOf(':');
  if (i <= 0 || i === tag.length - 1) return `tag «${tag}» is not <axis>:<value>`;
  const axis = tag.slice(0, i); const value = tag.slice(i + 1);
  const a = schema.axes[axis];
  if (!a) return `unknown axis «${axis}» (axes: ${Object.keys(schema.axes).join(' · ')})`;
  if (a.values && !a.values.includes(value)) return `unknown ${axis} «${value}» (allowed: ${a.values.join(' · ')})`;
  if (a.pattern && !a.pattern.test(value)) return `${axis} «${value}» does not match ${a.pattern.source}`;
  return null;
}

/** Pure: declared tags ⊕ legacy roles as role:<r> ⊕ implications (transitive) — sorted, unique. */
export function effectiveTags(declared: readonly string[], roles: readonly string[], schema: HostTagSchema | null): string[] {
  const out = new Set<string>(declared);
  for (const r of roles) if ((HOST_ROLES as readonly string[]).includes(r)) out.add(`role:${r}`);
  const imp = schema?.implies ?? {};
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of [...out]) for (const x of imp[t] ?? []) if (!out.has(x)) { out.add(x); grew = true; }
  }
  return [...out].sort();
}

/** First words of the note when a host holds itself: its readiness check failed, or its disk is short. */
export const NOT_READY = 'not ready: ', DISK_NOTE = 'disk pressure';
/** Such a hold ends by itself once the host is well, so it is no word about its registration. Read as «degraded», a spot that failed one check
 *  was replaced at once, without the minutes its policy gives it (`replace_after_min`). */
export const holdsItself = (h: { readonly health: HostHealth; readonly note?: string | null }): boolean =>
  h.health === 'reserved' && (h.note?.startsWith(NOT_READY) === true || h.note?.startsWith(DISK_NOTE) === true);

/** Pure: the registry health a host reads as — explicit, else mapped back from its route health. */
const REG_RANK: Readonly<Record<string, number>> = { ready: 0, onboarding: 1, sanitizing: 1, degraded: 1, standby: 2, down: 2, retired: 3 };
export function registryHealthOf(explicit: string | null | undefined, routeHealth: HostHealth, schema: HostTagSchema | null): string {
  const fromRoute = schema?.routeToHealth[routeHealth] ?? (routeHealth === 'healthy' ? 'ready' : routeHealth === 'unknown' ? 'unmeasured' : routeHealth === 'unhealthy' ? 'down' : 'degraded');
  if (!explicit) return fromRoute;
  // The stronger exclusion wins: a registry «ready» never lifts a policy / ledger route exclusion (reserved · unhealthy).
  if (routeHealth === 'healthy' || routeHealth === 'unknown') return explicit;
  return (REG_RANK[fromRoute] ?? 0) > (REG_RANK[explicit] ?? 0) ? fromRoute : explicit;
}

export interface SelectableHost {
  readonly host: string;
  readonly tags: readonly string[];
  readonly state: string;
  readonly registryHealth: string;
}

/** A parsed selector: AND over terms, OR inside a term. `tag:` prefixes are accepted and dropped. */
export type Selector = readonly (readonly string[])[];
export function parseSelector(sel: string): Selector {
  const terms = sel.replace(/\s*\|\s*/gu, '|').trim().split(/\s+/u).filter(Boolean);
  return terms.map(t => t.split('|').map(x => x.replace(/^tag:/u, '')).filter(Boolean)).filter(t => t.length > 0);
}

/** Pure: does a host match? `state:` / `health:` terms test the row fields; unless named, state:active ⊕ health:<default>. */
export function matchesSelector(h: SelectableHost, sel: Selector | string, schema: HostTagSchema | null): boolean {
  const s = typeof sel === 'string' ? parseSelector(sel) : sel;
  // The active · ready default is lifted only by a term made purely of that axis (`state:retired`, `health:down|health:degraded`).
  // A mixed OR term (`role:x | health:down`) keeps the defaults for the whole selector — no branch can widen it to retired rows.
  const namesState = s.some(t => t.every(x => x.startsWith('state:')));
  const namesHealth = s.some(t => t.every(x => x.startsWith('health:')));
  if (!namesState && h.state !== 'active') return false;
  if (!namesHealth && h.registryHealth !== (schema?.defaultSelectorHealth ?? 'ready')) return false;
  return s.every(term => term.some(x => {
    if (x === 'state:*' || x === 'health:*') return true;
    if (x.startsWith('state:')) return h.state === x.slice(6);
    if (x.startsWith('health:')) return h.registryHealth === x.slice(7);
    if (x.startsWith('host:')) return h.host === x.slice(5);
    return h.tags.includes(x);
  }));
}

/** Pure: the hosts a selector picks, in input order. */
export function selectFrom<T extends SelectableHost>(hosts: readonly T[], sel: string, schema: HostTagSchema | null): T[] {
  const s = parseSelector(sel);
  return hosts.filter(h => matchesSelector(h, s, schema));
}

/** Ratchet dispatch uses active, ready gate rows from the registry. Preserve the caller's placement order. */
export function ratchetGateHosts(hosts: readonly HostFact[], schema: HostTagSchema, requested?: readonly string[]): string[] {
  const eligible = new Set(hosts.filter(h =>
    /^[a-z0-9][a-z0-9_.-]*$/iu.test(h.host)
    && !h.hq && (!h.paid || h.paidApproved)
    && matchesSelector({ host: h.host, tags: effectiveTags(h.tags ?? [], h.roles, schema),
      state: h.state ?? 'active', registryHealth: registryHealthOf(h.registryHealth, h.health, schema) }, schema.purposeTags.tsc ?? 'role:gate', schema))
    .map(h => h.host));
  return requested === undefined ? [...eligible] : [...new Set(requested)].filter(h => eligible.has(h));
}
