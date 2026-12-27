// kit/supervisor-index/owners — KPI-OWNERS (대표 11-29 16:2x «관측만 하고 책임은 없던 현상, 지금 다 개선되었나요?»).
//
// S: the redundancy index (11-29 09:39) counted 136 detectors and 33 KPIs. 15 KPIs had no owner among the supervisors that stay,
//    7 outcomes were watched by two or more supervisors, and a detector could be registered with only a seat to card (loop.owner)
//    — nobody accountable for what it saw.
// C: D18 (LOOP-GRAPH-CORE) — identity lives in one agent.yaml; a graph names its owner supervisor with `supervisors:` (one
//    primary) and that supervisor's agent.yaml `supervises:` names the graph back with the KPIs it keeps for it.
// A: three pure readers over the repo tree and the case ledger:
//    - `detectorOwner(doc)`: the one owner supervisor a trigger graph declares (a `from_agent` shim is owned by its agent) — the
//      trigger registry's register door refuses a declaration without one (src/loops/trigger-cli.ts).
//    - `accountability(repoRoot)`: every KPI declared (agent.yaml kpis · graph body kpi) → its owners among the top supervisors
//      (agents no other agent supervises); every detector (trigger graph) → owned and paired, or why not.
//    - `detectActRatio(stateRoot)`: cases detected in the window that saw an action (acting · resolved · escalated) ÷ all detected.
//
// 세 얼굴: 관측 = `eln loop owners` ⊕ the supervisor-auditor facts (fleet-audit.observe) ⊕ op-eval.sh line / 판단 근거 = agent.yaml
//   `kpis` · `supervises` ⊕ graph `supervisors:` (nothing hardcoded — the top set is derived) / 수복과 인계 = an unowned detector
//   is refused at register · an unowned KPI or a second owner is a lint failure in src/kit/supervisor-index/owners.test.ts on the
//   shipped tree; the ratio is the auditor's fact line (its owner judge-butler reads it).
import { stageLabel } from '../../org/stage-label.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { parseGraphTemplateYaml } from '../../self-implement/graph-yaml.js';
import { readCases } from '../case-ledger/index.js';
import { oldAddressesOf, readMailAddressBook } from '../mail-door/addresses.js';
import { DEFAULT_ORG, orgSpaceOfSeat, type OrgMap } from '../../org/org-map.js';

const REF_RE = /^loop:([a-z][a-z0-9-]*)@([1-9]\d*)$/u;
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The owner supervisor a trigger graph declares — `{ agent }` or the reason it has none. */
export function detectorOwner(doc: unknown): { agent: string } | { error: string } {
  if (!isObj(doc)) return { error: 'not a mapping' };
  const loop = isObj(doc.loop) ? doc.loop : {};
  if (typeof loop.from_agent === 'string') return ID_RE.test(loop.from_agent) ? { agent: loop.from_agent } : { error: `from_agent ${loop.from_agent} is not an agent id` };
  const sups = Array.isArray(doc.supervisors) ? doc.supervisors.filter(isObj) : [];
  const primary = sups.filter(s => s.role === 'primary');
  if (primary.length !== 1) return { error: `supervisors: names ${primary.length} primary — a detector needs exactly one owner supervisor (supervisors: [{ ref: 'loop:<agent>@1', role: primary }])` };
  const m = REF_RE.exec(str(primary[0]!.ref));
  return m ? { agent: m[1]! } : { error: `supervisors: primary ref ${JSON.stringify(primary[0]!.ref)} is not loop:<agent>@<major>` };
}

export interface AgentDecl {
  readonly id: string; /** identity.address (default id upper-cased) — the name people see. */ readonly address: string; readonly kpis: readonly string[]; readonly trigger: string | null; readonly supervises: ReadonlyArray<{ graph: string; file: string | null; kpis: readonly string[] }>;
  /** LOOP-AGENT-SPACE: `space:` as declared (upper-cased) · null = none (the L0 seat's space — loopMembership resolves it). */
  readonly space?: string | null;
  /** RNR-LEDGER-SYNC-TC-SPACE: the coordinator this agent climbs to — graphs/policies/liaison-map.yaml `up:` of its address (THE
   *  membership source) · null = no liaison row. Read here once so every membership reader derives from the same line. */
  readonly up?: string | null;
  /** identity.voices — old addresses that still name this agent (COS ← STEWARD-MAIL). */
  readonly voices?: readonly string[];
  /** supervisor: as declared (duty → seat through the org map · or a literal seat). */
  readonly supervisor?: { readonly duty?: string; readonly seat?: string };
}
export interface DetectorRow { readonly graph: string; readonly file: string; readonly owner: string | null; readonly ok: boolean; readonly why: string }
export interface KpiRow { readonly kpi: string; readonly declaredBy: readonly string[]; readonly owners: readonly string[] }
export interface Accountability {
  readonly agents: readonly string[];
  /** Agents no other agent supervises (their trigger graph is in nobody's `supervises:`) — the accountable set. */
  readonly top: readonly string[];
  readonly detectors: readonly DetectorRow[];
  readonly kpis: readonly KpiRow[];
  readonly unownedKpis: readonly string[];
  readonly duplicateOwnerKpis: ReadonlyArray<{ kpi: string; owners: readonly string[] }>;
  readonly unownedDetectors: readonly string[];
}

const readYaml = (p: string): unknown => { try { return readGraphFile(p); } catch { return null; } };

/**
 * The owner scan reads graph_id, loop.from_agent, supervisors and body.kpi — reader fields that a Weave file already
 * carries next to `graph.id`. Projecting those once is the same document the full lower would hand back for this scan,
 * and a file that does not carry them still goes through the one reader. Read each path once: the scan used to lower
 * the same file three times (list, owner, KPI), which pushed `eln loop owners` over the sim seed budget.
 */
function ownerScanDoc(path: string, seen: Map<string, unknown>): unknown {
  if (seen.has(path)) return seen.get(path);
  let doc: unknown = null;
  try {
    const source = readFileSync(path, 'utf8');
    const raw: unknown = parse(source);
    // A Weave file that already names loop or supervisors cannot be caller-driven, so the scan's fields are the
    // raw ones (graph.id → graph_id). Anything else, including a caller-driven graph, still takes the one reader.
    if (isObj(raw) && raw.apiVersion === 'elanous.dev/graph/v2' && isObj(raw.graph) && typeof raw.graph.id === 'string' && ID_RE.test(raw.graph.id) && ('loop' in raw || 'supervisors' in raw)) {
      doc = { ...raw, graph_id: raw.graph.id };
    } else doc = readGraphFile(path);
  } catch { doc = null; }
  seen.set(path, doc);
  return doc;
}

/** Every agent.yaml under graphs/loop-agents (id · KPIs · its trigger · supervises rows). */
export function readAgents(repoRoot: string, parseYaml: (text: string) => unknown = parse): AgentDecl[] {
  const dir = join(repoRoot, 'graphs', 'loop-agents');
  if (!existsSync(dir)) return [];
  const book = readMailAddressBook();
  const liaison = readYaml(join(repoRoot, 'graphs', 'policies', 'liaison-map.yaml'));
  const actors = isObj(liaison) && isObj(liaison.actors) ? liaison.actors : {};
  const upOf = (address: string): string | null => { const a = actors[address]; return isObj(a) && str(a.up) ? str(a.up).toUpperCase() : null; };
  return readdirSync(dir).sort().flatMap(id => {
    let j: unknown;
    try { j = parseYaml(readFileSync(join(dir, id, 'agent.yaml'), 'utf8')); } catch { return []; }
    if (!isObj(j)) return [];
    const ident = isObj(j.identity) ? j.identity : {};
    const wake = isObj(j.wake) ? j.wake : {};
    const kpis = (Array.isArray(j.kpis) ? j.kpis : []).map(k => str(isObj(k) ? k.name : k)).filter(Boolean);
    const supervises = (Array.isArray(j.supervises) ? j.supervises : []).filter(isObj).map(r => ({ graph: str(r.graph), file: str(r.file) || null, kpis: (Array.isArray(r.kpis) ? r.kpis : []).map(str).filter(Boolean) }));
    const aid = str(ident.id) || id;
    const sup = isObj(j.supervisor) ? j.supervisor : {};
    const supervisor = str(sup.duty) ? { duty: str(sup.duty) } : str(sup.seat) ? { seat: str(sup.seat).toUpperCase() } : {};
    const address = (str(ident.address) || aid).toUpperCase();
    // DSP-RENAME: old addresses = identity.voices ⊕ the mail-door forward rows that end here (THE alias table · old rows read through it)
    const voices = [...new Set([...(Array.isArray(ident.voices) ? ident.voices : []).map(v => str(v).toUpperCase()).filter(Boolean), ...oldAddressesOf(address, book)])];
    return [{ id: aid, address, kpis, trigger: str(wake.registered_as) || null, supervises,
      space: str(j.space).trim().toUpperCase() || null, up: upOf(address), voices, supervisor }];
  });
}

/** One loop agent's membership: the els space it belongs to · declared in its agent.yaml (`space:`) or the space of its L0 seat. */
export interface LoopMember { readonly id: string; readonly address: string; readonly space: string; readonly declared: boolean; readonly l0: string }

/**
 * LOOP-AGENT-SPACE (대표 11-30 08:2x «루프 에이전트 특정 멤버십을 볼 수 있는 기능»): THE membership reader — `eln loop owners` ·
 * `eln org show` · `eln loop view` · `els ls` all read the space here (agent.yaml is the ledger · nothing keeps a copy).
 * Pure over the declarations and the org map; `org` absent = today's default org.
 */
export function loopMembership(agents: readonly AgentDecl[], org: OrgMap = DEFAULT_ORG, all: readonly AgentDecl[] = agents): LoopMember[] {
  return agents.map(a => {
    const l0 = a.supervisor?.seat ?? (a.supervisor?.duty ? org.duties[a.supervisor.duty] ?? DEFAULT_ORG.duties[a.supervisor.duty] ?? 'OP' : 'OP');
    const derived = upSpace(a, all);
    return { id: a.id, address: a.address, space: a.space ?? derived ?? orgSpaceOfSeat(org, l0), declared: !!(a.space ?? derived), l0 };
  });
}

/**
 * RNR-LEDGER-SYNC-TC-SPACE (대표 12-19 08:3x «중복된 원장은 제거 · 신호가 엇갈리게 만드는 것을 빼라»): the space a loop agent's
 * membership DERIVES from — the space of the coordinator its liaison-map `up:` names (that coordinator's own agent.yaml space, else
 * the coordinator's name: TC → TC · OP → OP). agent.yaml `space:` is only an exception (an infra loop that climbs to OP but lives
 * in SUP); writing the derived value again is a duplicate the organ-rnr lint refuses. null = no liaison row (the L0 seat decides).
 */
export function upSpace(a: Pick<AgentDecl, 'up'>, all: readonly Pick<AgentDecl, 'address' | 'space'>[]): string | null {
  if (!a.up) return null;
  return all.find(x => x.address === a.up)?.space ?? a.up;
}

/** The agent an id / address / old address names (case-insensitive) · undefined = none. */
export function findAgent(agents: readonly AgentDecl[], target: string): AgentDecl | undefined {
  const t = target.trim();
  return agents.find(a => a.id === t.toLowerCase()) ?? agents.find(a => a.address === t.toUpperCase()) ?? agents.find(a => (a.voices ?? []).includes(t.toUpperCase()));
}

/** Valid caller-driven graph (no loop:/supervisors:, parses as a graph template with command-less gates allowed). */
function isCallerDrivenGraph(doc: Record<string, unknown>, file: string): boolean {
  if ('loop' in doc || 'supervisors' in doc) return false;
  const normalized = Array.isArray(doc.nodes)
    ? { ...doc, nodes: doc.nodes.map(n => isObj(n) && !('recipe' in n) ? { ...n, recipe: 'none' } : n) }
    : doc;
  const parsed = parseGraphTemplateYaml(stringify(normalized), file);
  return parsed.errors.length === 0 && parsed.template !== undefined;
}

/** Trigger graph files: graphs/triggers/*.yaml (the registry's default set) ⊕ every `supervises[].file` elsewhere under graphs/. */
function detectorFiles(repoRoot: string, agents: readonly AgentDecl[], seen: Map<string, unknown>): string[] {
  const dir = join(repoRoot, 'graphs', 'triggers');
  const shipped = existsSync(dir) ? readdirSync(dir).filter(f => {
    if (!/\.ya?ml$/u.test(f) || f === 'recipes.yaml' || f.endsWith('.rhythm.yaml')) return false;
    const file = `graphs/triggers/${f}`;
    const doc = ownerScanDoc(join(dir, f), seen);
    // Caller-driven graphs are not detectors. Malformed declarations remain visible as errors.
    return !isObj(doc) || !str(doc.graph_id) || !isCallerDrivenGraph(doc, file);
  }).map(f => `graphs/triggers/${f}`) : [];
  const extra = agents.flatMap(a => a.supervises.filter(s => s.file).map(s => `graphs/${s.file}`));
  return [...new Set([...shipped, ...extra])].sort();
}

/** The name a person sees for an agent id: its mail address when that is not just the id upper-cased (COS-RENAME 11-30 ·
 *  steward-mail → «COS(steward-mail)») · else the id. Ids stay the key (JSON · lint) — this is display only. */
export function ownerLabels(agents: readonly Pick<AgentDecl, 'id' | 'address'>[]): (id: string) => string {
  const byId = new Map(agents.map(a => [a.id, a.address]));
  return (id: string) => { const a = byId.get(id); return stageLabel(a ?? id, a && a !== id.toUpperCase() ? `${a}(${id})` : id); };
}

/** KPI and detector accountability over the repo tree (structural · no state read). */
export function accountability(repoRoot: string): Accountability {
  const agents = readAgents(repoRoot);
  const byId = new Map(agents.map(a => [a.id, a]));
  const supervisorOfGraph = new Map<string, string[]>();
  for (const a of agents) for (const s of a.supervises) supervisorOfGraph.set(s.graph, [...(supervisorOfGraph.get(s.graph) ?? []), a.id]);
  const top = agents.filter(a => !(a.trigger && (supervisorOfGraph.get(a.trigger) ?? []).some(o => o !== a.id))).map(a => a.id);
  const topSet = new Set(top);
  const seen = new Map<string, unknown>();

  const detectors: DetectorRow[] = detectorFiles(repoRoot, agents, seen).map(file => {
    const doc = ownerScanDoc(join(repoRoot, file), seen);
    const graph = isObj(doc) ? str(doc.graph_id) : '';
    if (!graph) return { graph: file, file, owner: null, ok: false, why: 'unreadable or no graph_id' };
    const o = detectorOwner(doc);
    if ('error' in o) return { graph, file, owner: null, ok: false, why: o.error };
    const a = byId.get(o.agent);
    if (!a) return { graph, file, owner: o.agent, ok: false, why: `owner ${o.agent} has no graphs/loop-agents/${o.agent}/agent.yaml` };
    const isShim = isObj(doc) && isObj(doc.loop) && typeof doc.loop.from_agent === 'string';
    if (isShim) {
      if (topSet.has(a.id)) return { graph, file, owner: a.id, ok: true, why: 'the agent itself (top supervisor)' };
      const up = (supervisorOfGraph.get(graph) ?? []).filter(x => topSet.has(x));
      return up.length === 1 ? { graph, file, owner: up[0]!, ok: true, why: `agent ${a.id} · supervised by ${up[0]} (supervises: ${graph})` }
        : { graph, file, owner: null, ok: false, why: `agent ${a.id} is supervised but ${up.length} top supervisors name ${graph}` };
    }
    if (!topSet.has(a.id)) return { graph, file, owner: a.id, ok: false, why: `owner ${a.id} is itself supervised — name the top supervisor` };
    if (!a.supervises.some(s => s.graph === graph)) return { graph, file, owner: a.id, ok: false, why: `${a.id} agent.yaml supervises: does not name ${graph} (D18 pair)` };
    return { graph, file, owner: a.id, ok: true, why: `supervises: ${graph}` };
  });

  // declared KPIs: every agent.yaml kpis ⊕ every trigger graph body kpi
  const declared = new Map<string, Set<string>>();
  const declare = (kpi: string, by: string) => { if (kpi) declared.set(kpi, (declared.get(kpi) ?? new Set()).add(by)); };
  for (const a of agents) for (const k of a.kpis) declare(k, `agent:${a.id}`);
  for (const d of detectors) {
    const doc = ownerScanDoc(join(repoRoot, d.file), seen);
    const body = isObj(doc) && isObj(doc.body) ? doc.body : null;
    if (body && isObj(body.kpi)) declare(str(body.kpi.name), `graph:${d.graph}`);
  }
  const owners = new Map<string, Set<string>>();
  for (const a of agents) {
    if (!topSet.has(a.id)) continue;
    for (const k of [...a.kpis, ...a.supervises.flatMap(s => s.kpis)]) owners.set(k, (owners.get(k) ?? new Set()).add(a.id));
  }
  const kpis: KpiRow[] = [...declared.keys()].sort().map(k => ({ kpi: k, declaredBy: [...declared.get(k)!].sort(), owners: [...(owners.get(k) ?? [])].sort() }));
  const hasOverlappingOwners = (ownerIds: readonly string[]): boolean => {
    if (ownerIds.length <= 1) return false;
    // RNR-LEDGER-SYNC-TC-SPACE (#48153): the space is the declared exception, else the one derived from liaison-map `up:` — the same
    // rule loopMembership reads (the derived value is no longer written in agent.yaml).
    const spaces = ownerIds.map(id => { const a = byId.get(id); return a ? a.space ?? upSpace(a, agents) : null; });
    // Pairwise-disjoint space-scoped coordinator instances (e.g. MK/TC/UX super-agents) each own their space exclusively.
    return !(spaces.every(Boolean) && new Set(spaces).size === spaces.length);
  };
  return {
    agents: agents.map(a => a.id), top, detectors, kpis,
    unownedKpis: kpis.filter(k => !k.owners.length).map(k => k.kpi),
    duplicateOwnerKpis: kpis.filter(k => hasOverlappingOwners(k.owners)).map(k => ({ kpi: k.kpi, owners: k.owners })),
    unownedDetectors: detectors.filter(d => !d.ok).map(d => d.graph),
  };
}

/** Detect → act: cases detected inside the window (every domain under <stateRoot>/cases) and how many saw an action after
 *  the detection (acting · resolved · escalated). ratio null = nothing detected in the window · null result = unreadable. */
export function detectActRatio(stateRoot: string, now: Date, windowH: number): { detected: number; acted: number; ratio: number | null } | null {
  try {
    const dir = join(stateRoot, 'cases');
    if (!existsSync(dir)) return { detected: 0, acted: 0, ratio: null };
    const since = now.getTime() - windowH * 3_600_000;
    let detected = 0; let acted = 0;
    for (const f of readdirSync(dir).filter(x => /^[a-z][a-z0-9-]{0,62}\.jsonl$/u.test(x))) {
      for (const c of readCases(stateRoot, f.slice(0, -'.jsonl'.length))) {
        const at = Date.parse(c.detectedAt);
        if (!Number.isFinite(at) || at < since || at > now.getTime()) continue;
        detected += 1;
        if (c.history.some(h => h.state !== 'detected' && Date.parse(h.at) >= at)) acted += 1;
      }
    }
    return { detected, acted, ratio: detected ? acted / detected : null };
  } catch { return null; }
}

/** The three accountability numbers as one line (auditor facts · `eln loop owners` · op-eval.sh). */
export function ownersLine(a: Pick<Accountability, 'unownedKpis' | 'unownedDetectors' | 'duplicateOwnerKpis' | 'kpis' | 'detectors'>, r: ReturnType<typeof detectActRatio>): string {
  const pct = r === null ? '모름' : r.ratio === null ? `감지 0` : `${Math.round(r.ratio * 100)}% (${r.acted}/${r.detected})`;
  return `주인 없는 KPI ${a.unownedKpis.length}/${a.kpis.length}${a.unownedKpis.length ? ` (${a.unownedKpis.slice(0, 4).join(' · ')})` : ''}`
    + ` · 주인 둘 KPI ${a.duplicateOwnerKpis.length}`
    + ` · 보기만 하는 감지기 ${a.unownedDetectors.length}/${a.detectors.length}${a.unownedDetectors.length ? ` (${a.unownedDetectors.slice(0, 4).join(' · ')})` : ''}`
    + ` · 감지→행동 ${pct}`;
}

/**
 * BOARD-SEAT-OWNER (대표 11-30) — the throughput levers' owners next to the KPI owners: one row per constraint kind with its lever
 * (src/loops/throughput-controller.ts LEVERS) and the seat the top-blocker line names (graphs/policies/op-world.yaml top_blocker
 * kinds · «-» = no explicit policy owner). Pure; the CLI passes both tables.
 */
export function leverOwnerRows(levers: Readonly<Record<string, { readonly id: string; readonly owner: string }>>, blockerOwners: Readonly<Partial<Record<string, string>>>): string[] {
  return Object.entries(levers).map(([kind, l]) => `lever\t${kind}\t${l.id}\t${stageLabel(l.owner)}\t${stageLabel(blockerOwners[kind] ?? '-')}`);
}
