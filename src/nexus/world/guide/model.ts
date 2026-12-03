// NEXUS · world guide — the environment-independent world model an elan (Elan · the v5 task-mode loop agent · 대표 22:4x name) asks for when it wakes
// (WORLD-GUIDE-VIA-NEXUS ⊕ LOOP-V5-RECEPTOR-AUTOWIRE · 대표 12-02 21:5x «살아 있는 세포 · 기존 감독자들에게 신호 · 서로 조정» ·
// 22:2x «넥서스를 통해서 수호자 누군가가 현재 세계에 대한 안내를 해야 · 현재 엘라누스 환경에 최적화된 형태로는 개발하지 않습니다»).
//
// S: an elan needs to know «who owns my need · who listens · where can I run · what are my limits». Our federation spreads that
//    over federation.yaml · liaison-map.yaml (actors · R&R) · decision-routing.yaml · pipeline.yaml.
// C: an elan that reads those files directly only works inside this federation (a customer company space or a single desktop PC
//    has none of them), and an elan that hardcodes receivers sends to the wrong place after every org change.
// Q: what does an elan read so the same Elan code runs in any environment and follows today's org?
// A: one normalized world model (this file · schema world-model/1 · no federation-specific names) that the nexus serves and the
//    guardian keeps fresh from per-environment source adapters (./adapters). Pure — no I/O here.
//
// 세 얼굴: 관측 = `eln world guide` (version · age · source hash · signal owners · gaps) ⊕ guardian KPI world_guide_age_min /
//          판단 근거 = the model's `signals` rows (owner · subscribers · basis) ⊕ actors' `answers` · `up` /
//          수복과 인계 = an owner that does not answer climbs `up` · no owner at all = a comm-gap (the coordinator's first-class
//          incident `comm-gap:<kind>`) and the signal is held, never dropped.

/** The signal kinds an elan raises (대표 12-02 list). Generic names — no federation addresses. */
export const SIGNAL_KINDS = [
  'need.resource',      // a machine · slot · secret scope · LLM lane
  'need.capacity',      // wake more instances from the dormant pool (division request)
  'health.stall',       // heartbeat · stall · ladder exhausted
  'pr.ready',           // a PR ready with a same-head receipt
  'evidence.ready',     // an evidence receipt (E4 · sim)
  'proposal.over-cap',  // a graph diff / template draft outside the parent's caps
  'result.done',        // the result envelope
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export const isSignalKind = (s: string): s is SignalKind => (SIGNAL_KINDS as readonly string[]).includes(s);

/** The answer a receptor posts back (the owner's verb). One per signal kind. */
export const RESPONSE_OF: Readonly<Record<SignalKind, readonly string[]>> = {
  'need.resource': ['supplied', 'denied'],
  'need.capacity': ['capacity.decided'],
  'health.stall': ['health.judged'],
  'pr.ready': ['land.scheduled', 'land.refused'],
  'evidence.ready': ['judge.result'],
  'proposal.over-cap': ['proposal.decided'],
  'result.done': ['result.ack'],
};

export type ActorClass = 'person' | 'agent' | 'loop' | 'service' | 'elan';
/** yes = a person / tab answers · budget = a loop's voice answers · no = never answers (waiting on it climbs `up`). */
export type Answers = 'yes' | 'budget' | 'no';
export interface GuideActor {
  readonly id: string;
  readonly class: ActorClass;
  readonly area: string;
  readonly answers: Answers;
  readonly slaMin: number;
  readonly up: string | null;
}
/** `owner` may be the literal PARENT: the elan's own requester owns it (result.done) · `fallback` = when the elan has no parent. */
export const PARENT = '@parent';
export interface SignalRoute {
  readonly owner: string | null;
  readonly subscribers: readonly string[];
  /** Where the adapter read it (for `eln world guide` and lint) — e.g. «rnr 머신 관리 A» · «single-pc default». */
  readonly basis: string;
  readonly fallback?: string | null;
}
export interface GuideCapsule { readonly id: string; readonly host: string; readonly runtime: string; readonly costClass: 'free' | 'low' | 'mid' | 'high' | 'unknown' }
export interface GuideSecretScope { readonly scope: string; readonly owner: string }
export interface GuideContractStage { readonly id: string; readonly owner: string | null; readonly kpi: string | null }
export interface GuideContract { readonly id: string; readonly stages: readonly GuideContractStage[] }
export interface GuideSource { readonly name: string; readonly hash: string | null }
/** ELAN-WORKDIR-CONTRACT · the workdir facts of this world an Elan's receptor reads (대표 12-03 21:3x «세포 수용체처럼») — every
 *  key optional: a fact the adapter does not know is left out (the Elan names it «unobservable», never guesses). Relative roots
 *  are under the repo. `gate` = where bodies run their pregate (tool · hosts · mode). */
export interface GuideWorkdir {
  readonly repo?: string | null;
  readonly worktreeRoot?: string | null;
  readonly salvageRoot?: string | null;
  readonly eln?: readonly string[] | null;
  /** hosts = named hosts (may be empty) · hostRole = the resource-facts role the gate host is routed from (null = none). */
  readonly gate?: { readonly tool: string; readonly hosts: readonly string[]; readonly hostRole?: string | null; readonly mode: string | null } | null;
}

export interface WorldModel {
  readonly schema: 'world-model/1';
  /** The adapter that built it (federation · single-pc · …). */
  readonly adapter: string;
  /** sha256 over every source's content — the cache key: unchanged sources = the same model = no new version. */
  readonly sourceHash: string;
  readonly sources: readonly GuideSource[];
  /** Who opens the first-class comm-gap incident when a signal has no owner (the top coordinator of this world). */
  readonly coordinator: string;
  readonly actors: readonly GuideActor[];
  readonly signals: Readonly<Record<SignalKind, SignalRoute>>;
  readonly capsules: readonly GuideCapsule[];
  readonly secretScopes: readonly GuideSecretScope[];
  /** Named numeric limits (caps · budgets) — names are the adapter's, values are numbers. */
  readonly limits: Readonly<Record<string, number>>;
  readonly contracts: readonly GuideContract[];
  /** Optional workdir facts (ELAN-WORKDIR-CONTRACT) — absent = the adapter gives none. */
  readonly workdir?: GuideWorkdir;
}

// ── validation (the JSON Schema world-model.schema.json says the same — this is the runtime check) ──────────────────────

const ID_RE = /^[A-Za-z@][A-Za-z0-9._:@-]{0,63}$/u;
const CLASSES: readonly ActorClass[] = ['person', 'agent', 'loop', 'service', 'elan'];
const ANSWERS: readonly Answers[] = ['yes', 'budget', 'no'];
const COSTS = ['free', 'low', 'mid', 'high', 'unknown'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Structural errors of a model (empty = valid). Fail-closed: the store refuses an invalid model. */
export function validateWorldModel(v: unknown): string[] {
  const e: string[] = [];
  if (!isObj(v)) return ['model: not an object'];
  if (v.schema !== 'world-model/1') e.push('schema must be world-model/1');
  for (const k of ['adapter', 'sourceHash', 'coordinator'] as const) if (typeof v[k] !== 'string' || !v[k]) e.push(`${k}: non-empty string required`);
  if (!Array.isArray(v.sources)) e.push('sources: array required');
  const ids = new Set<string>();
  if (!Array.isArray(v.actors)) e.push('actors: array required');
  else v.actors.forEach((a, i) => {
    if (!isObj(a) || typeof a.id !== 'string' || !ID_RE.test(a.id)) { e.push(`actors[${i}].id invalid`); return; }
    if (ids.has(a.id)) e.push(`actors[${i}].id duplicate ${a.id}`);
    ids.add(a.id);
    if (!CLASSES.includes(a.class as ActorClass)) e.push(`actors.${a.id}.class must be ${CLASSES.join('|')}`);
    if (!ANSWERS.includes(a.answers as Answers)) e.push(`actors.${a.id}.answers must be ${ANSWERS.join('|')}`);
    if (typeof a.slaMin !== 'number' || a.slaMin < 0) e.push(`actors.${a.id}.slaMin must be ≥ 0`);
    if (a.up !== null && typeof a.up !== 'string') e.push(`actors.${a.id}.up must be string|null`);
  });
  if (!isObj(v.signals)) e.push('signals: object required');
  else for (const k of SIGNAL_KINDS) {
    const r = v.signals[k];
    if (!isObj(r)) { e.push(`signals.${k}: required`); continue; }
    if (r.owner !== null && typeof r.owner !== 'string') e.push(`signals.${k}.owner must be string|null`);
    if (!Array.isArray(r.subscribers) || r.subscribers.some(s => typeof s !== 'string')) e.push(`signals.${k}.subscribers must be string[]`);
    if (typeof r.basis !== 'string') e.push(`signals.${k}.basis required`);
  }
  if (!Array.isArray(v.capsules)) e.push('capsules: array required');
  else v.capsules.forEach((c, i) => { if (!isObj(c) || typeof c.id !== 'string' || typeof c.host !== 'string' || typeof c.runtime !== 'string' || !COSTS.includes(String(c.costClass))) e.push(`capsules[${i}] invalid`); });
  if (!Array.isArray(v.secretScopes)) e.push('secretScopes: array required');
  if (!isObj(v.limits) || Object.values(v.limits).some(n => typeof n !== 'number' || !Number.isFinite(n))) e.push('limits: object of finite numbers required');
  if (!Array.isArray(v.contracts)) e.push('contracts: array required');
  if (v.workdir !== undefined) {
    const w = v.workdir;
    if (!isObj(w)) e.push('workdir: object required');
    else {
      for (const k of ['repo', 'worktreeRoot', 'salvageRoot'] as const) if (w[k] !== undefined && w[k] !== null && (typeof w[k] !== 'string' || !w[k])) e.push(`workdir.${k}: non-empty string|null`);
      if (w.eln !== undefined && w.eln !== null && (!Array.isArray(w.eln) || !w.eln.length || w.eln.some(x => typeof x !== 'string'))) e.push('workdir.eln: non-empty string[]|null');
      if (w.gate !== undefined && w.gate !== null) {
        const g = w.gate;
        if (!isObj(g) || typeof g.tool !== 'string' || !g.tool || !Array.isArray(g.hosts) || g.hosts.some(h => typeof h !== 'string') || (g.mode !== null && typeof g.mode !== 'string')) e.push('workdir.gate: {tool, hosts[], mode|null}');
      }
    }
  }
  return e;
}

// ── resolution (what an elan does at wake: kind → owner · subscribers) ────────────────────────────────────────────────

export interface Receptor {
  readonly kind: SignalKind;
  /** The address that owns this signal now · null = no owner (gap). */
  readonly owner: string | null;
  readonly subscribers: readonly string[];
  readonly basis: string;
  /** Set when the declared owner does not answer and the signal climbed `up` to `owner`. */
  readonly rerouted?: { readonly from: string; readonly why: string };
  /** Set when nobody owns it: the comm-gap incident key the coordinator opens (the signal is held, never dropped). */
  readonly gap?: { readonly key: string; readonly why: string; readonly coordinator: string };
}

export const commGapKey = (kind: SignalKind): string => `comm-gap:${kind}`;

/** Resolve one signal kind against the model. `parent` = the elan's requester (owner PARENT rows only). Pure. */
export function resolveSignal(model: WorldModel, kind: SignalKind, o: { parent?: string | null } = {}): Receptor {
  const route = model.signals[kind];
  const actors = new Map(model.actors.map(a => [a.id, a]));
  const gap = (why: string): Receptor => ({ kind, owner: null, subscribers: route?.subscribers ?? [], basis: route?.basis ?? 'none',
    gap: { key: commGapKey(kind), why, coordinator: model.coordinator } });
  if (!route) return gap('the world model has no row for this signal kind');
  let declared = route.owner;
  if (declared === PARENT) declared = o.parent?.trim() ? o.parent.trim() : route.fallback ?? null;
  if (!declared) return gap(`no owner declared (${route.basis})`);
  const a = actors.get(declared);
  // The parent may be an elan (an elan instance, not necessarily registered) — it answers by its own result loop; every other owner must be an actor.
  if (!a) return route.owner === PARENT && o.parent?.trim() ? { kind, owner: declared, subscribers: route.subscribers, basis: `${route.basis} · parent` }
    : gap(`owner ${declared} is not an actor of this world (dead address)`);
  if (a.answers !== 'no') return { kind, owner: a.id, subscribers: route.subscribers.filter(s => s !== a.id), basis: route.basis };
  // Climb `up` to the first actor that answers (the liaison WAIT-TARGET rule, generic).
  const seen = new Set<string>([a.id]);
  let cur = a.up ? actors.get(a.up) : undefined;
  while (cur && cur.answers === 'no' && cur.up && !seen.has(cur.id)) { seen.add(cur.id); cur = actors.get(cur.up); }
  if (!cur || cur.answers === 'no') return gap(`owner ${a.id} does not answer and nobody above it does`);
  return { kind, owner: cur.id, subscribers: route.subscribers.filter(s => s !== cur!.id), basis: route.basis,
    rerouted: { from: a.id, why: `${a.id} does not answer — up to ${cur.id} (SLA ${cur.slaMin} min)` } };
}

/** Every kind (or the given ones) resolved — the table `eln world guide` / `eln signal owners` prints. */
export function resolveAll(model: WorldModel, kinds: readonly SignalKind[] = SIGNAL_KINDS, o: { parent?: string | null } = {}): Receptor[] {
  return kinds.map(k => resolveSignal(model, k, o));
}

/** The signal kinds `address` owns or hears in this model (a receptor's own inbox filter). */
export function kindsHeardBy(model: WorldModel, address: string): { owns: SignalKind[]; hears: SignalKind[] } {
  const owns: SignalKind[] = []; const hears: SignalKind[] = [];
  for (const r of resolveAll(model)) {
    if (r.owner === address) owns.push(r.kind);
    else if (r.subscribers.includes(address)) hears.push(r.kind);
  }
  return { owns, hears };
}

/** One table row per kind (stable text for the CLI and the sim receipts). */
export function receptorLine(r: Receptor): string {
  if (r.gap) return `${r.kind.padEnd(18)} 주인 없음 → ${r.gap.coordinator} 일급 사건 ${r.gap.key} · ${r.gap.why}`;
  const subs = r.subscribers.length ? r.subscribers.join(',') : '-';
  return `${r.kind.padEnd(18)} 주인 ${r.owner} · 구독 ${subs} · 근거 ${r.basis}${r.rerouted ? ` · 위로 ${r.rerouted.from}→${r.owner}` : ''}`;
}

/** No guide in the nexus yet (a fresh install · the nexus unreachable): the minimal world — the elan's parent (its L0) owns
 *  every signal, it runs only locally (remote capsules 0), no limits beyond the parent's. Never guessed beyond that. */
export function minimalWorld(parent: string): WorldModel {
  const p = parent.trim();
  const signals = {} as Record<SignalKind, SignalRoute>;
  for (const k of SIGNAL_KINDS) signals[k] = { owner: p, subscribers: [], basis: 'minimal world: no guide yet — the parent (L0) owns it' };
  return { schema: 'world-model/1', adapter: 'minimal', sourceHash: 'minimal', sources: [], coordinator: p,
    actors: [{ id: p, class: 'agent', area: 'parent (L0)', answers: 'yes', slaMin: 0, up: null }],
    signals, capsules: [{ id: 'local', host: 'local', runtime: 'inline', costClass: 'free' }], secretScopes: [], limits: {}, contracts: [] };
}
