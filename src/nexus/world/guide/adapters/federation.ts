// NEXUS · world guide · federation adapter — our federation's sources → the generic world model (WORLD-GUIDE-VIA-NEXUS).
//
// Sources (read by the guardian, never by an elan): graphs/policies/liaison-map.yaml (actors · R&R A/R/C/I · up) ⊕
// graphs/policies/decision-routing.yaml (decision kinds → owner · domain) ⊕ graphs/contracts/pipeline.yaml (stage A · capacity
// exception · optional: absent before PIPELINE-RNR-ONE-STREAM lands) ⊕ <stateRoot>/federation.yaml (hosts · retired seats) ⊕
// graphs/policies/world-guide.yaml (signal kind → which row of those sources answers it — the only mapping, no owner literals).
//
// Owner precedence per signal kind (R&R is the root of responsibility · 대표 11-30 «책임은 A 가 진다»):
//   ① the decision kind's R&R domain → that domain's A (liaison-map rnr) · subscribers = the domain's R·C·I actors
//      (a declared domain with no single A = NO owner → comm-gap · never a silent fallback)
//   ② no domain → the pipeline row the mapping names (stage A · exceptions.<name>) when pipeline.yaml exists
//   ③ else the decision kind's own owner
// Pure: `buildFederationModel(texts)` · the file reading is `readFederationSources` (fail-open per file: a missing file = hash null).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { accountableOf, derivedSubscribers, parseLiaisonMap, type LiaisonMap } from '../../../../kit/liaison/index.js';
import { parseDecisionRouting, type DecisionRouting } from '../../../../kit/decision-routing/index.js';
import { PARENT, SIGNAL_KINDS, type GuideActor, type GuideCapsule, type GuideContract, type GuideWorkdir, type SignalKind, type SignalRoute, type WorldModel } from '../model.js';

const REPO = join(import.meta.dir, '../../../../..');
export const FEDERATION_SOURCE_PATHS = {
  liaison: join(REPO, 'graphs/policies/liaison-map.yaml'),
  decisionRouting: join(REPO, 'graphs/policies/decision-routing.yaml'),
  pipeline: join(REPO, 'graphs/contracts/pipeline.yaml'),
  mapping: join(REPO, 'graphs/policies/world-guide.yaml'),
} as const;

export interface FederationTexts {
  readonly liaison: string | null;
  readonly decisionRouting: string | null;
  readonly pipeline: string | null;
  readonly federation: string | null;
  readonly mapping: string | null;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const up = (v: unknown): string | null => { const s = str(v); return s ? s.toUpperCase() : null; };
const sha = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** sha256 over every source (name ⊕ content · missing = a fixed marker) — the model version key. */
export function sourcesHash(texts: FederationTexts): string {
  const h = createHash('sha256');
  for (const [k, v] of Object.entries(texts).sort(([a], [b]) => a.localeCompare(b))) h.update(`${k}\0${v ?? '<missing>'}\0`, 'utf8');
  return h.digest('hex');
}

interface MappingRow { readonly decisionKind: string | null; readonly pipelineStage: string | null; readonly pipelineException: string | null; readonly owner: string | null; readonly fallbackKind: string | null }
export interface GuideMapping { readonly coordinator: string; readonly rows: Readonly<Record<SignalKind, MappingRow>>; readonly maxAgeMin: number; readonly workdir?: GuideWorkdir | null }

/** `federation.workdir:` of world-guide.yaml → the model's workdir facts (ELAN-WORKDIR-CONTRACT · only the keys it names). */
function workdirOf(v: unknown): GuideWorkdir | null {
  const w = obj(v);
  if (!Object.keys(w).length) return null;
  const g = obj(w.gate);
  const out: { -readonly [K in keyof GuideWorkdir]: GuideWorkdir[K] } = {};
  if (str(w.repo)) out.repo = str(w.repo);
  if (str(w.worktree_root)) out.worktreeRoot = str(w.worktree_root);
  if (str(w.salvage_root)) out.salvageRoot = str(w.salvage_root);
  if (Array.isArray(w.eln) && w.eln.length && w.eln.every(x => typeof x === 'string')) out.eln = w.eln as string[];
  if (str(g.tool)) out.gate = { tool: str(g.tool)!, hosts: Array.isArray(g.hosts) ? (g.hosts as unknown[]).map(String) : [], hostRole: str(g.host_role), mode: str(g.mode) };
  return out;
}

export function parseGuideMapping(text: string | null): { mapping: GuideMapping | null; errors: string[] } {
  const errors: string[] = [];
  if (!text) return { mapping: null, errors: ['world-guide.yaml missing'] };
  let y: Record<string, unknown>;
  try { y = obj(parse(text)); } catch (e) { return { mapping: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (y.schema !== 'world-guide/1') errors.push('schema must be world-guide/1');
  const fed = obj(y.federation);
  const coordinator = up(fed.coordinator);
  if (!coordinator) errors.push('federation.coordinator required');
  const sig = obj(fed.signals);
  const rows = {} as Record<SignalKind, MappingRow>;
  for (const k of SIGNAL_KINDS) {
    const r = obj(sig[k]);
    const row: MappingRow = { decisionKind: str(r.decision_kind), pipelineStage: str(r.pipeline_stage), pipelineException: str(r.pipeline_exception),
      owner: r.owner === PARENT ? PARENT : up(r.owner), fallbackKind: str(r.fallback_kind) };
    if (!row.decisionKind && !row.owner) errors.push(`federation.signals.${k}: decision_kind or owner required`);
    rows[k] = row;
  }
  const maxAgeMin = typeof obj(y.freshness).max_age_min === 'number' ? obj(y.freshness).max_age_min as number : 30;
  return { mapping: errors.length ? null : { coordinator: coordinator!, rows, maxAgeMin, workdir: workdirOf(fed.workdir) }, errors };
}

interface PipelineFacts { readonly stages: Map<string, { A: string | null; kpi: string | null; to: string[] }>; readonly order: string[]; readonly exceptions: Map<string, string>; readonly limits: Record<string, number> }
function pipelineFacts(text: string | null): PipelineFacts | null {
  if (!text) return null;
  let y: Record<string, unknown>;
  try { y = obj(parse(text)); } catch { return null; }
  const stages = new Map<string, { A: string | null; kpi: string | null; to: string[] }>();
  const exceptions = new Map<string, string>();
  const limits: Record<string, number> = {};
  for (const [id, v] of Object.entries(obj(y.stages))) {
    const s = obj(v);
    const to = Array.isArray(obj(s.output).to) ? (obj(s.output).to as unknown[]).map(up).filter((x): x is string => !!x) : [];
    stages.set(id, { A: up(s.A), kpi: str(obj(s.kpi).name), to });
    for (const [ek, ev] of Object.entries(obj(s.exceptions))) { const a = up(ev); if (a && !exceptions.has(ek)) exceptions.set(ek, a); }
    const knob = obj(s.knob);
    if (typeof knob.max === 'number' && str(knob.name)) limits[`${id}.${str(knob.name)}`] = knob.max;
  }
  for (const [k, v] of Object.entries(obj(y.balance))) if (typeof v === 'number') limits[`balance.${k}`] = v;
  const order = Array.isArray(y.order) ? (y.order as unknown[]).map(String) : [...stages.keys()];
  return { stages, order, exceptions, limits };
}

const CLASS_OF = { person: 'person', seat: 'agent', coach: 'agent', loop: 'loop', service: 'service' } as const;
const ANSWERS_OF = (a: true | false | 'budget'): GuideActor['answers'] => (a === true ? 'yes' : a === false ? 'no' : 'budget');

/** Seats federation.yaml retired (`org.seats.<X>: null`) — not actors of today's world. */
export function retiredSeats(text: string | null): Set<string> {
  if (!text) return new Set();
  try { return new Set(Object.entries(obj(obj(obj(parse(text)).org).seats)).filter(([, v]) => v === null).map(([k]) => k.toUpperCase())); } catch { return new Set(); }
}
function capsulesOf(text: string | null): GuideCapsule[] {
  const out: GuideCapsule[] = [{ id: 'local', host: 'local', runtime: 'inline', costClass: 'free' }];
  if (!text) return out;
  try { for (const h of Object.keys(obj(obj(parse(text)).hosts)).sort()) out.push({ id: `ssh:${h}`, host: h, runtime: 'ssh', costClass: 'unknown' }); } catch { /* fail-open */ }
  return out;
}

function routeOf(kind: SignalKind, row: MappingRow, map: LiaisonMap, routing: DecisionRouting, pipe: PipelineFacts | null, actorIds: Set<string>): SignalRoute {
  const live = (xs: readonly string[]): string[] => xs.filter(x => actorIds.has(x));
  if (row.owner === PARENT) {
    const fk = row.fallbackKind ? routing.kinds.get(row.fallbackKind) : undefined;
    const fallback = fk ? (fk.domain ? accountableOf(map.rnr, fk.domain) : fk.owner) : null;
    return { owner: PARENT, subscribers: [], basis: `the elan's parent${fk ? ` · no parent → decision kind ${fk.kind}` : ''}`, fallback };
  }
  if (row.owner) return { owner: row.owner, subscribers: [], basis: 'world-guide.yaml owner' };
  const k = row.decisionKind ? routing.kinds.get(row.decisionKind) : undefined;
  if (!k) return { owner: null, subscribers: [], basis: `decision kind ${row.decisionKind} missing in decision-routing.yaml` };
  if (k.domain) {
    const A = accountableOf(map.rnr, k.domain);
    if (!map.rnr.domains.has(k.domain)) return { owner: null, subscribers: [], basis: `rnr domain ${k.domain} missing (decision kind ${k.kind})` };
    if (!A) return { owner: null, subscribers: [], basis: `rnr ${k.domain} has no single A (decision kind ${k.kind})` };
    return { owner: A, subscribers: live(derivedSubscribers(map.rnr, map.actors, k.domain, A)), basis: `rnr ${k.domain} A (decision kind ${k.kind})` };
  }
  if (pipe && row.pipelineStage && pipe.stages.get(row.pipelineStage)?.A) {
    const s = pipe.stages.get(row.pipelineStage)!;
    return { owner: s.A, subscribers: live(s.to.filter(t => t !== s.A)), basis: `pipeline ${row.pipelineStage} A` };
  }
  if (pipe && row.pipelineException && pipe.exceptions.get(row.pipelineException))
    return { owner: pipe.exceptions.get(row.pipelineException)!, subscribers: [], basis: `pipeline exceptions.${row.pipelineException}` };
  return { owner: k.owner || null, subscribers: [], basis: `decision kind ${k.kind} owner` };
}

/** Build the model from source texts. Errors (unparsable liaison / routing / mapping) → model null. Pure. */
export function buildFederationModel(texts: FederationTexts): { model: WorldModel | null; errors: string[] } {
  const errors: string[] = [];
  const { map, errors: le } = texts.liaison ? parseLiaisonMap(texts.liaison) : { map: null, errors: ['liaison-map.yaml missing'] };
  const { routing, errors: re } = texts.decisionRouting ? parseDecisionRouting(texts.decisionRouting) : { routing: null, errors: ['decision-routing.yaml missing'] };
  const { mapping, errors: me } = parseGuideMapping(texts.mapping);
  if (!map) errors.push(...le.map(e => `liaison-map: ${e}`));
  if (!routing) errors.push(...re.map(e => `decision-routing: ${e}`));
  if (!mapping) errors.push(...me.map(e => `world-guide: ${e}`));
  if (!map || !routing || !mapping) return { model: null, errors };
  const retired = retiredSeats(texts.federation);
  const actors: GuideActor[] = [...map.actors.values()].filter(a => !retired.has(a.address)).map(a => ({ id: a.address, class: CLASS_OF[a.kind],
    area: a.area, answers: ANSWERS_OF(a.answerable), slaMin: a.slaMin, up: a.up }));
  const ids = new Set(actors.map(a => a.id));
  const pipe = pipelineFacts(texts.pipeline);
  const signals = {} as Record<SignalKind, SignalRoute>;
  for (const k of SIGNAL_KINDS) signals[k] = routeOf(k, mapping.rows[k], map, routing, pipe, ids);
  const contracts: GuideContract[] = pipe ? [{ id: 'pipeline', stages: pipe.order.map(id => ({ id, owner: pipe.stages.get(id)?.A ?? null, kpi: pipe.stages.get(id)?.kpi ?? null })) }] : [];
  const sources = (Object.entries(texts) as [keyof FederationTexts, string | null][]).map(([name, t]) => ({ name, hash: t === null ? null : sha(t) }));
  return { model: { schema: 'world-model/1', adapter: 'federation', sourceHash: sourcesHash(texts), sources, coordinator: mapping.coordinator,
    actors, signals, capsules: capsulesOf(texts.federation), secretScopes: [], limits: { ...(pipe?.limits ?? {}), 'guide.max_age_min': mapping.maxAgeMin }, contracts,
    ...(mapping.workdir ? { workdir: mapping.workdir } : {}) }, errors };
}

const readOrNull = (p: string): string | null => { try { return existsSync(p) ? readFileSync(p, 'utf8') : null; } catch { return null; } };
/** The live sources (federation.yaml = the universe's own · <stateRoot>/federation.yaml · isolation: no homedir fallback). */
export function readFederationSources(stateRoot: string, paths: Partial<typeof FEDERATION_SOURCE_PATHS> = {}): FederationTexts {
  const p = { ...FEDERATION_SOURCE_PATHS, ...paths };
  return { liaison: readOrNull(p.liaison), decisionRouting: readOrNull(p.decisionRouting), pipeline: readOrNull(p.pipeline),
    federation: readOrNull(join(stateRoot, 'federation.yaml')), mapping: readOrNull(p.mapping) };
}
