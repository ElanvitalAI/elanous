// kit/liaison — LIAISON-MAP · 연락 지도 (대표 11-30 11:3x «OP·조율자·감독의 유기적 관계 = 연락체계» · 19:3x «상황 진단 및 전파가 조율자와
// 루프 에이전트 사이에 상호 소통이 잘 안 되는 구조» · 19:4x «KPI 정렬 · 조직 문제 진단이 OP 의 존재 이유»).
//
// S: 11-30 — 손·BRD 가 DSP 회신을 무한 대기(목소리 예산이 답을 접음) · OP·els·BRD·DSP·수호자가 같은 상황을 다섯 원천으로
//    봐서 진단이 엇갈림 · 착지 40분 정지가 주인 한 곳에만 · 원격 원장 번호(#3440)를 HQ 에서 못 풂 · «준비 칸 수» 단계에 주인 KPI 없음.
// C: 관계 · 구독 · 숫자 · 번호 · KPI 줄기가 코드 여러 곳과 우편 습관에 흩어져 있었다.
// Q: 누구에게 묻고(답할 수 있나 · 몇 분) · 사건을 누가 같이 듣고 · 어떤 숫자를 같이 보고 · 어느 단계가 목표를 깎는지 한 곳에서 답하려면?
// A: graphs/policies/liaison-map.yaml ⊕ 사건 정책 파일 ⊕ 이 순수 kit — parse · 주소 풀기(별칭 = addresses.yaml ⊕ voices) · 대기 재라우팅(up) ·
//    사건 구독자 · 팬아웃 줄 · 목소리 예산 면제 판정 · 상황 한 줄 ⊕ 가장 모자란 단계 · host:id · lint. 파일 I/O 는 정책 해석과 캐시 로더(fail-open).
//
// 세 얼굴: 관측 = 사건 팬아웃 버스 줄(refs incident:<key> ⊕ seat:<구독자> ⊕ liaison:<kind>) ⊕ `<snapshots>/situation.json` ⊕ WORLD·루프 턴의
//          «상황» 줄 / 판단 근거 = liaison-map.yaml(answerable · sla_min · up · events · kpi_tree) ⊕ throughput-targets.yaml /
//          수복과 인계 = answerable=false 상대의 대기는 up 으로(fed-state waiting-missing) · 구독 사건의 답은 예산 밖 · lint 빨강 = eln federation lint.
import { organId } from '../../loop-agent/organ-id.js';
import { landingPolicy } from '../../loops/rail-landing-policy.js';
import { lintFlowKpi, type FlowKpiContract } from '../../federation/flow-kpi.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { accountableOf, derivedSubscribers, parseRnr, type Rnr } from './rnr.js';
import { isServerBody, opsNumber } from '../ops-values/reader.js';
import { aExecutionSituationLine, type AExecutionKpiSummary } from './a-execution-kpi.js';

export const LIAISON_MAP_PATH = join(import.meta.dir, '../../../graphs/policies/liaison-map.yaml');
export const REPO_ROOT = join(import.meta.dir, '../../..');

export type Answerable = true | false | 'budget';
export type ActorKind = 'person' | 'seat' | 'coach' | 'loop' | 'service';
export interface Actor {
  readonly address: string; readonly kind: ActorKind; readonly area: string; readonly answerable: Answerable; readonly slaMin: number;
  readonly up: string | null; readonly side: readonly string[]; readonly down: readonly string[];
  /** TC-ORG-REPARENT: who takes this actor's mail when its body is silent (mail-readers.yaml `deputy_when_silent` opts an address in). */
  readonly deputy?: string;
  /** Seat KPIs declared here (loop KPIs live in agent.yaml) — name → direction. */
  readonly primaryKpi?: string;
  readonly kpis: Readonly<Record<string, 'at_least' | 'at_most'>>;
}
export interface LiaisonEvent {
  readonly kind: string; readonly match: RegExp; readonly owner: string; readonly subscribers: readonly string[];
  /** RNR-MAP-ONE-SOURCE: the rnr domain (owner = its A · subscribers = its R·C·I ⊕ also) · null = ops meta event · undefined = not declared. */
  readonly domain?: string | null;
  readonly also: readonly string[];
  /** As written (lint compares them with the R&R) — null when the map derives them. */
  readonly ownerDeclared: string | null; readonly declaredSubscribers: readonly string[] | null;
}
export type Want = { readonly at_least: number | string } | { readonly at_most: number | string };
/** `owner` = the stage's rnr A (RNR-MAP-ONE-SOURCE) unless the row writes one (`ownerDeclared` · lint: it must equal the A). */
export interface KpiStage { readonly stage: string; readonly owner: string; readonly ownerDeclared: string | null; readonly kpi: string; readonly sign: '+' | '-'; readonly measure: string | null; readonly want: Want | null }
export interface LiaisonMap {
  readonly actors: ReadonlyMap<string, Actor>;
  readonly events: readonly LiaisonEvent[];
  readonly kpiTree: { readonly targets: string; readonly root: string; readonly stages: readonly KpiStage[] };
  /** R&R 지도 — the root the KPI stage owners and the incident subscribers derive from (src/kit/liaison/rnr.ts). */
  readonly rnr: Rnr;
  /** SITUATION-AWARE — the ONE definition of the situation board rows (name · meaning · owner) · `situation_board` in the map. */
  readonly board?: readonly BoardRow[];
}
/** One situation board row: the label the line prints · what it means · its owner (a kpi_tree stage's owner, or written). */
export interface BoardRow { readonly key: string; readonly label: string; readonly means: string; readonly stage: string | null; readonly owner: string }

const up = (s: unknown): string => (typeof s === 'string' ? s.trim().toUpperCase() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(up).filter(Boolean) : []);
const KINDS: readonly ActorKind[] = ['person', 'seat', 'coach', 'loop', 'service'];

/** Only sibling leaves are read. Never resolve imports recursively. */
function readLeaf(path: string, file: unknown): unknown {
  if (typeof file !== 'string' || !/^[\w-]+\.yaml$/u.test(file)) {
    throw new Error('liaison imports must be sibling YAML filenames');
  }
  return parse(readFileSync(join(dirname(path), file), 'utf8'));
}

function readRows(path: string, file: unknown): unknown[] {
  const rows = readLeaf(path, file);
  if (!Array.isArray(rows) || !rows.length) throw new Error(`${file}: expected a nonempty row list`);
  return rows;
}

/** Preserve pipeline order and first-match incident routing. Inline maps remain valid. */
export function resolveLiaisonPolicy(text: string, path = LIAISON_MAP_PATH): Record<string, unknown> {
  const policy = obj(parse(text));
  if ('stage_imports' in policy) {
    const files = policy.stage_imports;
    const tree = obj(policy.kpi_tree);
    if (!Array.isArray(files) || !files.length || !Array.isArray(tree.stages)) {
      throw new Error('stage_imports requires a nonempty list and kpi_tree.stages');
    }
    const stages = [...tree.stages, ...files.flatMap(file => readRows(path, file))];
    const names = stages.map(row => obj(row).stage);
    if (new Set(names).size !== names.length) throw new Error('duplicate KPI stage across liaison modules');
    tree.stages = stages;
    delete policy.stage_imports;
  }
  if ('board_import' in policy) {
    if ('situation_board' in policy) throw new Error('board_import conflicts with inline situation_board');
    policy.situation_board = readRows(path, policy.board_import);
    delete policy.board_import;
  }
  if (!('event_imports' in policy)) return policy;
  const imports = policy.event_imports;
  if ('events' in policy || !Array.isArray(imports) || imports.length === 0) {
    throw new Error('event_imports requires a nonempty list and no inline events');
  }

  const events: Record<string, unknown> = Object.create(null);
  for (const file of imports) {
    const module = obj(readLeaf(path, file));
    const entries = Object.entries(module);
    if (!entries.length || 'event_imports' in module || 'stage_imports' in module || 'board_import' in module) {
      throw new Error(`${file}: expected a flat incident mapping`);
    }
    for (const [kind, event] of entries) {
      if (kind in events) throw new Error(`${file}: duplicate incident ${kind}`);
      events[kind] = event;
    }
  }

  const { event_imports: _imports, ...inline } = policy;
  return { ...inline, events: { ...events } };
}

/** Parse the map. Structural errors are returned (fail-closed for lint) — readers use `loadLiaisonMap` (null on error). */
export function parseLiaisonMap(text: string, path = LIAISON_MAP_PATH): { map: LiaisonMap | null; errors: string[] } {
  const errors: string[] = [];
  let y: Record<string, unknown>;
  try { y = resolveLiaisonPolicy(text, path); } catch (e) { return { map: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (y.schema !== 'liaison-map/1') errors.push('schema must be liaison-map/1');
  const actors = new Map<string, Actor>();
  for (const [k, v] of Object.entries(obj(y.actors))) {
    const r = obj(v); const address = up(k);
    const kind = String(r.kind ?? '') as ActorKind;
    if (!KINDS.includes(kind)) { errors.push(`actors.${address}: kind must be ${KINDS.join('|')}`); continue; }
    const answerable: Answerable | null = r.answerable === true ? true : r.answerable === false ? false : r.answerable === 'budget' ? 'budget' : null;
    if (answerable === null) { errors.push(`actors.${address}: answerable must be true · false · budget`); continue; }
    const slaMin = typeof r.sla_min === 'number' && r.sla_min >= 0 ? r.sla_min : NaN;
    if (!Number.isFinite(slaMin)) { errors.push(`actors.${address}: sla_min (minutes ≥ 0) required`); continue; }
    const kpis: Record<string, 'at_least' | 'at_most'> = {};
    for (const [n, d] of Object.entries(obj(r.kpis))) if (d === 'at_least' || d === 'at_most') kpis[n] = d; else errors.push(`actors.${address}.kpis.${n}: at_least | at_most`);
    actors.set(address, { address, kind, area: String(r.area ?? ''), answerable, slaMin, up: up(r.up) || null, side: list(r.side), down: list(r.down), ...(up(r.deputy) ? { deputy: up(r.deputy) } : {}), ...(typeof r.primary_kpi === 'string' ? { primaryKpi: r.primary_kpi } : {}), kpis });
  }
  const rnr = parseRnr(y.rnr, errors);
  const events: LiaisonEvent[] = [];
  for (const [kind, v] of Object.entries(obj(y.events))) {
    const r = obj(v);
    let match: RegExp;
    try { match = new RegExp(String(r.match ?? ''), 'u'); } catch { errors.push(`events.${kind}: match is not a regex`); continue; }
    if (!r.match) { errors.push(`events.${kind}: match required`); continue; }
    const ownerDeclared = up(r.owner) || null;
    const declaredSubscribers = 'subscribers' in r ? list(r.subscribers) : null;
    const also = list(r.also);
    const domain = !('domain' in r) ? undefined : r.domain === null ? null : String(r.domain);
    if (typeof domain === 'string') {
      const owner = ownerDeclared ?? accountableOf(rnr, domain) ?? '';
      events.push({ kind, match, owner, subscribers: derivedSubscribers(rnr, actors, domain, owner, also), domain, also, ownerDeclared, declaredSubscribers });
    } else events.push({ kind, match, owner: ownerDeclared ?? '', subscribers: declaredSubscribers ?? also, ...(domain === null ? { domain } : {}), also, ownerDeclared, declaredSubscribers });
  }
  const kt = obj(y.kpi_tree);
  const stages: KpiStage[] = [];
  for (const s of Array.isArray(kt.stages) ? kt.stages : []) {
    const r = obj(s);
    const sign = r.sign === '+' || r.sign === '-' ? r.sign : null;
    if (!r.stage || !sign) { errors.push(`kpi_tree.stages: stage and sign (+|-) required (${JSON.stringify(r.stage ?? '?')})`); continue; }
    const w = obj(r.want);
    for (const bound of ['at_most', 'at_least']) {
      const ref = w[bound];
      if (typeof ref === 'string' && ref.startsWith('director-catch.yaml#') && !isServerBody()) {
        w[bound] = opsNumber(ref);
      }
      if (typeof ref === 'string' && ref.startsWith('hand-triage.yaml#')) {
        const { triagePolicy } = require('../stall-elan/triage-policy.js') as typeof import('../stall-elan/triage-policy.js');
        w[bound] = triagePolicy()[ref.split('#')[1]!];
      }
    }
    if (w.at_most === '$rail.lag_card_min') w.at_most = landingPolicy().lag_card_min;
    const want: Want | null = 'at_least' in w ? { at_least: w.at_least as number | string } : 'at_most' in w ? { at_most: w.at_most as number | string } : null;
    const ownerDeclared = up(r.owner) || null;
    stages.push({ stage: String(r.stage), owner: ownerDeclared ?? accountableOf(rnr, String(r.stage)) ?? '', ownerDeclared, kpi: typeof r.kpi === 'string' ? r.kpi : '', sign, measure: typeof r.measure === 'string' ? r.measure : null, want });
  }
  const board: BoardRow[] = [];
  for (const b of Array.isArray(y.situation_board) ? y.situation_board : []) {
    const r = obj(b);
    if (typeof r.key !== 'string' || typeof r.label !== 'string' || typeof r.means !== 'string') { errors.push(`situation_board: key · label · means required (${JSON.stringify(r.key ?? '?')})`); continue; }
    const stage = typeof r.stage === 'string' ? r.stage : null;
    const owner = up(r.owner) || (stage ? stages.find(x => x.stage === stage)?.owner ?? accountableOf(rnr, stage) ?? '' : '');
    if (stage && !stages.some(x => x.stage === stage)) errors.push(`situation_board.${r.key}: stage ${stage} is not a kpi_tree stage`);
    board.push({ key: r.key, label: r.label, means: r.means, stage, owner });
  }
  const map: LiaisonMap = { actors, events, rnr, board,
    kpiTree: { targets: typeof kt.targets === 'string' ? kt.targets : '', root: typeof kt.root === 'string' ? kt.root : '', stages } };
  return { map: errors.length ? null : map, errors };
}

let cache: { map: LiaisonMap | null; at: number } | null = null;
/** The live map (cached 60 s · fail-open: unreadable → null and every caller keeps its pre-map behavior). */
export function loadLiaisonMap(path: string = LIAISON_MAP_PATH, nowMs = Date.now()): LiaisonMap | null {
  if (path === LIAISON_MAP_PATH && cache && nowMs - cache.at < 60_000) return cache.map;
  let map: LiaisonMap | null = null;
  try { map = parseLiaisonMap(readFileSync(path, 'utf8'), path).map; } catch { map = null; }
  if (path === LIAISON_MAP_PATH) cache = { map, at: nowMs };
  return map;
}
export { accountableOf, decisionRoute, derivedSubscribers, EMPTY_ACTION_RIGHTS, formatActionRights, lintRnr, rnrCard, type Rnr, type RnrActionRights, type RnrDomain, type RnrFinding } from './rnr.js';
export {
  aExecutionSituationLine, computeAExecutionKpi, computeAExecutionKpiSafe, crossCheckExistingMeter, formatAExecutionRetroSection,
  type AccountableExecutionBreakdown, type ExistingMeterCounts, type MeterCrossCheck, type UnobservedReason, type ActionEventKind, type ActorActionEvent, type AExecutionCounts,
  type AExecutionKpiSummary, type ClassifiedDirective, type ComputeAExecutionKpiInput, type DirectiveOutcomeStatus,
  type DirectiveRecord, type NonExecutionReasonRow,
} from './a-execution-kpi.js';
export function resetLiaisonCacheForTest(): void { cache = null; }

// ── addresses ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Alias rows the map derives (never declares): addresses.yaml forward / automation ⊕ agent.yaml voices. */
export interface AliasSource { readonly forwards: ReadonlyMap<string, string>; readonly voices: ReadonlyMap<string, string> }
/** The main address of `address`: an actor · an old address (forward / automation chain) · a loop voice. Unknown → itself. */
export function mainAddress(map: LiaisonMap, address: string, aliases?: AliasSource | null): string {
  let cur = organId(address);
  for (let i = 0; i < 8 && !map.actors.has(cur); i++) {
    const next = aliases?.forwards.get(cur) ?? aliases?.voices.get(cur);
    if (!next || next === cur) break;
    cur = organId(next);
  }
  return cur;
}

/** WAIT-TARGET: who to wait on instead of `party` — itself when it answers · else up the map to the first party that answers
 *  (true or budget). null = the party answers (or the map does not know it). */
export function rerouteWait(map: LiaisonMap, party: string, aliases?: AliasSource | null): { to: string; why: string } | null {
  const main = mainAddress(map, party, aliases);
  const a = map.actors.get(main);
  if (!a || a.answerable !== false) return null;
  let cur: Actor | undefined = a; const seen = new Set<string>();
  while (cur && cur.answerable === false && cur.up && !seen.has(cur.address)) { seen.add(cur.address); cur = map.actors.get(cur.up); }
  if (!cur || cur.answerable === false) return null;
  return { to: cur.address, why: `${main} 는 답하지 않는다(연락 지도 answerable=false · ${a.kind}) — 지도의 위 ${cur.address} 에게 묻는다(SLA ${cur.slaMin}분)` };
}

/** SELF-ESCALATION-GUARD (LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE · 12-04 · mail #292299 TRAIN-MANAGER → TRAIN-MANAGER «KPI 위반»):
 *  where an escalation from `from` addressed to `to` really goes. `to` itself unless it is `from` (same main address) — then
 *  one step up this map. null = `to` is `from` but the map has no `up` for it (the caller
 *  falls back to the org's escalation-parent). Pure. */
export function escalationTarget(map: LiaisonMap, from: string, to: string, aliases?: AliasSource | null): { to: string; rerouted: boolean } | null {
  const self = mainAddress(map, from, aliases);
  if (mainAddress(map, to, aliases) !== self) return { to, rerouted: false };
  const parent = map.actors.get(self)?.up ?? null;
  return parent && mainAddress(map, parent, aliases) !== self ? { to: parent, rerouted: true } : null;
}

/** The live guard every loop-agent escalation passes (kit · not per agent): the map's answer, else — when `to` is `from` and the
 *  map cannot say — the org's escalation-parent (when that is not `from` too). Fail-open: anything unreadable keeps `to`. */
export function liveEscalationTarget(from: string, to: string, map: LiaisonMap | null = loadLiaisonMap()): string {
  try { if (map) { const r = escalationTarget(map, from, to); if (r) return r.to; } } catch { /* fail-open */ }
  if (up(from) !== up(to)) return to;
  try {
    const hq = (require('../../org/org-map.js') as typeof import('../../org/org-map.js')).orgDuty('escalation-parent');
    if (up(hq) !== up(from)) return up(hq);
  } catch { /* fail-open */ }
  return to;
}

// ── events (incident fan-out) ─────────────────────────────────────────────────────────────────────────────────────

export const eventOf = (map: LiaisonMap, incidentKey: string): LiaisonEvent | null => map.events.find(e => e.match.test(incidentKey)) ?? null;

const operationsEventsCache = new WeakMap<LiaisonMap, readonly LiaisonEvent[]>();
/** Operations routes are the explicitly registered operational incident kinds, not the broader response subscriptions. */
export function operationsEventOf(map: LiaisonMap, incidentKey: string): LiaisonEvent | null {
  let events = operationsEventsCache.get(map);
  if (!events) {
    try {
      const kinds = obj(readLeaf(LIAISON_MAP_PATH, 'liaison-incidents-operations.yaml'));
      events = map.events.filter(e => Object.hasOwn(kinds, e.kind));
      operationsEventsCache.set(map, events);
    } catch { return null; }
  }
  return events.find(e => e.match.test(incidentKey)) ?? null;
}

export interface FanoutLine { readonly to: string; readonly body: string; readonly refs: readonly string[]; readonly key: string }
/** One bus line per subscriber of the incident's kind (the owner hears it by the incident's own mail). Same incident episode ⊕
 *  state = same dedupe key (a merged detection posts nothing new) · the resolve line pairs with the open line by refs. */
export function fanoutLines(map: LiaisonMap, e: { key: string; state: 'opened' | 'resolved'; owner: string; detail: string; since: string; severity?: string }): FanoutLine[] {
  const ev = eventOf(map, e.key);
  if (!ev) return [];
  const owner = up(e.owner) || ev.owner;
  const head = e.state === 'opened'
    ? `[사건 ${e.key} · ${ev.kind}${e.severity ? ` · ${e.severity}` : ''} · 주인 ${owner}] ${e.detail.slice(0, 280)}`
    : `[사건 ${e.key} 닫힘 · ${ev.kind} · 주인 ${owner}] ${e.detail.slice(0, 200)}`;
  return ev.subscribers.filter(s => s !== owner).map(to => ({ to,
    body: `${head} · 구독 ${to}(연락 지도) · 답은 목소리 예산 밖`,
    refs: [`incident:${e.key}`, `seat:${to}`, `seat:${owner}`, `liaison:${ev.kind}`],
    key: `liaison:${e.key}:${e.since}:${e.state}:${to}` }));
}

/** VOICE-BUDGET: does `text` (a mail to `address`) answer / ask about an incident whose kind `address` owns or subscribes to?
 *  Returns the incident key (the reason it is outside the budget) or null. */
export function subscribedIncidentIn(map: LiaisonMap, address: string, text: string, aliases?: AliasSource | null): string | null {
  const me = mainAddress(map, address, aliases);
  for (const m of text.matchAll(/(?:incident:|\[사건 )([^\s·\]]+)/gu)) {
    const key = m[1]!; const ev = eventOf(map, key);
    if (ev && (ev.owner === me || ev.subscribers.includes(me))) return key;
  }
  return null;
}

// ── host:id ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** «<host>:3440» → { host, id } when the host is a registered host (kit/resource-facts — the ssh allow-list) · else null. */
export function parseHostId(hosts: readonly string[], raw: string): { host: string; id: number } | null {
  const m = /^([a-z][a-z0-9-]{0,31}):([1-9]\d{0,15})$/u.exec(raw.trim().toLowerCase());
  if (!m) return null;
  const id = Number(m[2]);
  if (!Number.isSafeInteger(id)) return null;
  if (!hosts.map(h => h.toLowerCase()).includes(m[1]!)) return null;
  return { host: m[1]!, id };
}
/** The ref a relayed copy carries so HQ finds it by its origin number. */
export const originRef = (host: string, id: number): string => `origin:${host}:${id}`;

// ── situation (one line, the same for every coordinator · loop · OP) ──────────────────────────────────────────────

export interface Situation {
  readonly at: string;
  readonly readyToClaimPerH?: number | null;
  readonly seatAndGoalMin?: number | null;
  readonly capGapResolveRatio?: number | null;
  /** BRD's primary KPI: cells the conductor can place now (supply-refill's own tick) · null = unmeasured */
  readonly placeableRosterDepth?: number | null;
  /** GUARDIAN's primary KPI: goal-minutes per hour without a seat (its room-flow.json) · null = unmeasured */
  readonly goalRoomWaitMin?: number | null;
  /** SUPPLY-KPI-PICKABLE-PER-IDLE — BRD's control KPI: the conductor-pickable goals ÷ idle bodies (kit/supply-pickable) · null = unmeasured */
  readonly pickablePerIdle?: number | null;
  readonly pickableGoals?: number | null;
  readonly pickableIdle?: import('../supply-pickable/index.js').IdleBodies | null;
  readonly pickableWhy?: Readonly<Record<string, number>> | null;
  readonly pickableFloor?: number | null;
  readonly blockResolveP50Min?: number | null;
  readonly prescriptionConsumeP50Min?: number | null;
  readonly fleetGoalsDonePerHour?: number | null;
  readonly fleetGoalsToPrRatio?: number | null;
  /** PREGATE-DESK-KPI-CORE-PROOF (A = GATE-DESK) — the desk's pregate KPI row, first window · null = not measured (never 0) · absent = not read. */
  readonly opsInstallLagMin?: number | null;
  readonly pregateCoreProofRed?: number | null; readonly pregateCoreProofUnmeasured?: number | null; readonly pregateRatchetRed?: number | null;
  /** PR-INVENTORY-KPI (A = TC · R = DSP ⊕ PR triage) — the «PR 재고» stage from pr-triage.json `inventory` (kit/pr-aging/inventory) ·
   *  null = not measured (no / stale triage file · every fact unknown — never 0) · absent = not read. */
  readonly openPrInventory?: number | null; readonly prAgeP90H?: number | null; readonly draftStale24h?: number | null; readonly redFailUntouched4h?: number | null; readonly passedWaiting1h?: number | null;
  readonly landsPerH: number | null; readonly greensPerH: number | null;
  readonly targets: { readonly lands_per_hour: number; readonly greens_per_hour: number };
  readonly slots: number | null; readonly readyPrs: number | null; readonly idleHands: number | null;
  readonly blockedHands: number | null; readonly blockedBy: Readonly<Record<string, number>>;
  readonly readyCells: number | null; readonly awaitingPregate: number | null; readonly judgeWaitMin: number | null;
  readonly openIncidents: number | null;
  readonly reviewWaiting?: number | null; readonly reviewSlots?: number | null;
  /** REVIEW-WAITING-KPI-DEAD-ROWS-3 — exhausted review heads counted beside the active wait, same policy and head key. */
  readonly reviewDeadRows?: number | null;
  /** RAIL-ACTOR-LEDGER — the newest install-kind row of the rail stage ledger (kit/stage-ledger) · absent = not read. */
  readonly lastInstall?: { readonly at: string; readonly host: string; readonly kind: string; readonly outcome: string; readonly actor: string | null; readonly target: string | null } | null;
  /** REVIEW-STAGE-ONE-LEDGER (SITUATION-REVIEW-QUEUE) — live queue summary from the ONE review stage ledger. */
  readonly reviewQueue?: { readonly waiting: number; readonly running: number; readonly done: number; readonly cleared: number; readonly blocked: number; readonly cap: number | null } | null;
  /** WIP-GUARD-AUTOPARK «손 전환 지연» (kit/work-pull/hand-switch · 배정 A = DSP) — p50 minutes from a hand's hand-off (PR ready ⊕
   *  green receipt · or block) to its next claim · absent / null = not read. */
  readonly handSwitchP50?: number | null;
  readonly handSwitch?: { readonly p50Min: number | null; readonly closed: number; readonly wantMin: number; readonly slowMin: number;
    readonly slow: readonly { readonly seat: string; readonly minutes: number; readonly reason?: string; readonly ref: string; readonly why?: string }[];
    readonly unread?: readonly string[] } | null;
  /** RNR-A-EXECUTION-KPI — 1-hour accountable-actor directive execution rate & non-execution reasons · absent = unread. */
  readonly aExecutionKpi?: AExecutionKpiSummary | null;
  /** GUARDIAN-CAPACITY-DOOR — the guardian's resource KPI numbers (liaison-map kpi_tree measure) · null = not read. */
  readonly resLoadPerCpuMax?: number | null; readonly resSubsBreached?: number | null; readonly resBurstReady?: number | null;
  /** REPAIR-LANE (landing-heal · R of the train manager) — <stateRoot>/land-graph/repair-lane.json · absent = not read. */
  readonly repairLane?: { readonly at: string; readonly waiting: number; readonly repairedToday: number; readonly unrepairable: number; readonly rework: number } | null;
  /** HQ-STANDBY-READINESS-GRAPH — the board row hq_standby («대기 본부») from the READY source (<stateRoot>/hq-standby/ready.json ·
   *  graphs/triggers/hq-standby.yaml) · absent / null = not read. */
  readonly hqStandby?: import('../../hq/standby-readiness.js').HqStandbyRow | null;
  /** PIPELINE-RNR-ONE-STREAM (kit/pipeline · graphs/contracts/pipeline.yaml) — the review stage's wait the slots cannot take in one round
   *  (review stage ledger waiting − review slots · ≥ 0) · the COS balance breaches · the guardian supply lag · the board in one line ·
   *  absent / null = not read. */
  readonly reviewWaitingOverSlots?: number | null;
  readonly pipelineBalanceBreaches?: number | null; readonly pipelineSupplyLagMaxMin?: number | null; readonly pipeline?: string | null;
  /** RES-MAINT-WINDOW-ON-BOARD — hosts out of the pool (guardian maintenance window · world row meta.maintenance), soonest
   *  return first · absent/null = not read · empty hosts = every host in the pool. */
  readonly maintenance?: { readonly hosts: ReadonlyArray<{ readonly host: string; readonly phase: 'draining' | 'maintenance'; readonly until: string | null }> } | null;
}
const n = (x: number | null | undefined): string => (x === null || x === undefined ? '?' : String(x));
const localHhmm = (iso: string): string => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** «정비 N · 복귀 HH:MM» (local time of the soonest return · ? = unknown) · '' = no host out (or not read). */
export function maintenanceText(m: Situation['maintenance']): string {
  if (!m || m.hosts.length === 0) return '';
  const until = m.hosts.find(h => h.until !== null && Number.isFinite(Date.parse(h.until)))?.until ?? null;
  return `정비 ${m.hosts.length} · 복귀 ${until ? localHhmm(until) : '?'}`;
}
/** SITUATION-AWARE (cache) — a band so the line changes only when the number moves meaningfully: < 5 exact · else «10~14». */
export const band = (x: number | null | undefined): string => {
  if (x === null || x === undefined || !Number.isFinite(x)) return '?';
  const v = Math.round(x);
  if (v < 5) return String(v);
  const lo = Math.floor(v / 5) * 5;
  return `${lo}~${lo + 4}`;
};
/** SITUATION-AWARE (cache) — the time floored to a 10-minute bucket («07:40Z»). */
export const tenMinBucket = (at: string): string => { const hm = at.slice(11, 16); return /^\d\d:\d\d$/u.test(hm) ? `${hm.slice(0, 4)}0` : hm; };

/** `stable` = the byte-stable form a loop-agent turn carries (10-minute time · banded numbers · fixed order) — same state → same bytes. */
export function situationLine(s: Situation, o: { stable?: boolean } = {}): string {
  const n = o.stable ? band : (x: number | null | undefined): string => (x === null || x === undefined ? '?' : String(x));
  // stable: sort by the BANDED value (then key) so two counts inside one band never swap order between turns
  const rank = (v: number): number => (o.stable ? (v < 5 ? v : Math.floor(v / 5) * 5) : v);
  const maint = maintenanceText(s.maintenance);
  const by = Object.entries(s.blockedBy).sort((a, b) => rank(b[1]) - rank(a[1]) || a[0].localeCompare(b[0])).slice(0, 3).map(([k, v]) => `${k} ${n(v)}`).join('·');
  if (o.stable) return `상황 ${tenMinBucket(s.at)}Z · 착지 ${n(s.landsPerH)}/${s.targets.lands_per_hour}h · 초록 ${n(s.greensPerH)}/${s.targets.greens_per_hour}h · 슬롯 ${n(s.slots)} · ready PR ${n(s.readyPrs)} · 리뷰 대기 ${n(s.reviewWaiting ?? null)} · 리뷰 슬롯 ${n(s.reviewSlots ?? null)} · 쉬는 손 ${n(s.idleHands)} · 막힌 손 ${n(s.blockedHands)}${by ? `(${by})` : ''} · 준비 칸 ${n(s.readyCells)} · 열린 사건 ${n(s.openIncidents)}${s.handSwitch !== undefined ? ` · 손 전환 p50 ${s.handSwitch ? band(s.handSwitch.p50Min) : '?'}m` : ''}${maint ? ` · ${maint}` : ''}`;
  return `상황 ${s.at.slice(11, 16)}Z · 착지 ${n(s.landsPerH)}/${s.targets.lands_per_hour}h · 초록 ${n(s.greensPerH)}/${s.targets.greens_per_hour}h · 슬롯 ${n(s.slots)} · ready PR ${n(s.readyPrs)} · 리뷰 대기 ${n(s.reviewWaiting ?? null)} · 리뷰 슬롯 ${n(s.reviewSlots ?? null)} · 쉬는 손 ${n(s.idleHands)} · 막힌 손 ${n(s.blockedHands)}${by ? `(${by})` : ''} · 준비 칸 ${n(s.readyCells)} · 열린 사건 ${n(s.openIncidents)}${s.handSwitch !== undefined ? ` · ${handSwitchFragment(s.handSwitch)}` : ''}${maint ? ` · ${maint}` : ''}`;
}
/** «손 전환 p50 2.5m/≤3m · 10m+ 1(HAND-AGY-2 WIP 막힘 14m)» · unread = «손 전환 ?». */
function handSwitchFragment(h: Situation['handSwitch']): string {
  if (!h) return '손 전환 ?';
  const slow = h.slow.slice(0, 3).map((e) => `${e.seat} ${e.reason ?? '?'} ${Math.round(e.minutes)}m`).join('·');
  return `손 전환 p50 ${h.p50Min === null ? '?' : `${h.p50Min}m`}/≤${h.wantMin}m${h.slow.length ? ` · ${h.slowMin}m+ ${h.slow.length}(${slow})` : ''}${h.unread?.length ? ` · 미확인 ${h.unread.join('·')}` : ''}`;
}

const wantValue = (v: number | string, targets: Readonly<Record<string, number>>): number | null => {
  if (typeof v === 'number') return v;
  const m = /^\$targets\.([a-z_]+)$/u.exec(v);
  if (!m) return null;
  if (typeof targets[m[1]!] === 'number') return targets[m[1]!]!;
  // SUPPLY-KPI-PICKABLE-PER-IDLE: a target the situation does not carry (pickable_per_idle) is read from its one source
  try { return (require('../../loop-agent/v3/agent-yaml.js') as typeof import('../../loop-agent/v3/agent-yaml.js')).standingThroughputTarget(m[1]!); } catch { return null; }
};
/** The stage short of its want by the largest relative gap (0..1). Unmeasured stages are skipped. null = every stage meets it. */
export function weakestStage(map: LiaisonMap, s: Situation): { stage: KpiStage; value: number; want: string; gap: number } | null {
  let best: { stage: KpiStage; value: number; want: string; gap: number } | null = null;
  for (const st of map.kpiTree.stages) {
    if (!st.measure || !st.want) continue;
    const value = (s as unknown as Record<string, unknown>)[st.measure];
    if (typeof value !== 'number') continue;
    let gap = 0; let want = '';
    if ('at_least' in st.want) { const w = wantValue(st.want.at_least, s.targets); if (w === null || w <= 0) continue; gap = Math.max(0, (w - value) / w); want = `≥ ${w}`; }
    else { const w = wantValue(st.want.at_most, s.targets); if (w === null) continue; gap = value > w ? (value - w) / Math.max(value, 1) : 0; want = `≤ ${w}`; }
    if (gap > 0 && (!best || gap > best.gap)) best = { stage: st, value, want, gap };
  }
  return best;
}
/** The weakest stage's name ⊕ owner (the review override included) · null = none. */
export function weakestOwner(map: LiaisonMap, s: Situation): { stage: string; owner: string } | null {
  const w = weakestStage(map, s);
  // PIPELINE-RNR-ONE-STREAM: the 리뷰 KPI row is measured now (reviewWaitingOverSlots) — when it is the weakest, the review line keeps its words
  if (s.reviewWaiting != null && s.reviewSlots != null && s.reviewWaiting > s.reviewSlots && (!w || w.stage.stage === '리뷰' || (s.reviewWaiting - s.reviewSlots) / s.reviewWaiting > w.gap)) return { stage: '리뷰', owner: 'REVIEW-LOOP' };
  return w ? { stage: w.stage.stage, owner: w.stage.owner } : null;
}
export function gapLine(map: LiaisonMap, s: Situation, o: { stable?: boolean } = {}): string {
  const w = weakestStage(map, s);
  if (s.reviewWaiting != null && s.reviewSlots != null && s.reviewWaiting > s.reviewSlots && (!w || w.stage.stage === '리뷰' || (s.reviewWaiting - s.reviewSlots) / s.reviewWaiting > w.gap)) return `가장 모자란 단계 = 리뷰 → 리뷰 루프 · 대기 ${o.stable ? band(s.reviewWaiting) : s.reviewWaiting}`;
  return w ? `가장 모자란 단계 = ${w.stage.stage} → 주인 ${w.stage.owner} · ${w.stage.kpi} ${o.stable ? band(w.value) : w.value} (기준 ${w.want})` : '가장 모자란 단계 = 없음(전 단계 기준 충족)';
}

/** Build the situation from the throughput snapshot (the pulse's live reading) ⊕ the fed snapshot's open blocks ⊕ incidents. */
export function situationFrom(tp: {
  now: string; targets: { landsPerH: number; greensPerH: number }; landsLastHour: number | null; greensLastHour: number | null;
  land: { readyToLand: number | null; slots: number | null } | null; hands: { free: readonly string[]; holdingIdle: readonly string[] } | null;
  frozen: readonly { to: string }[] | null; readyCells: number | null; awaitingPregate: readonly unknown[] | null;
}, extra: { openBlocks?: Readonly<Record<string, number>> | null; judgeWaitMin?: number | null; openIncidents?: number | null; reviewWaiting?: number | null; reviewSlots?: number | null } = {}): Situation {
  const blockedBy: Record<string, number> = {};
  for (const f of tp.frozen ?? []) blockedBy[`✋${up(f.to)}`] = (blockedBy[`✋${up(f.to)}`] ?? 0) + 1;
  for (const [k, v] of Object.entries(extra.openBlocks ?? {})) if (v > 0) blockedBy[`대기${up(k)}`] = (blockedBy[`대기${up(k)}`] ?? 0) + v;
  const blocked = tp.frozen === null && !extra.openBlocks ? null : Object.values(blockedBy).reduce((a, b) => a + b, 0);
  return { at: tp.now, landsPerH: tp.landsLastHour, greensPerH: tp.greensLastHour, targets: { lands_per_hour: tp.targets.landsPerH, greens_per_hour: tp.targets.greensPerH },
    slots: tp.land?.slots ?? null, readyPrs: tp.land?.readyToLand ?? null, idleHands: tp.hands ? tp.hands.free.length + tp.hands.holdingIdle.length : null,
    blockedHands: blocked, blockedBy, readyCells: tp.readyCells, awaitingPregate: tp.awaitingPregate?.length ?? null,
    judgeWaitMin: extra.judgeWaitMin ?? null, openIncidents: extra.openIncidents ?? null, reviewWaiting: extra.reviewWaiting ?? null, reviewSlots: extra.reviewSlots ?? null };
}

export const SITUATION_FILE = 'situation.json';
/** The two lines every coordinator · loop · OP turn carries (read from `<snapshots>/situation.json`) · '' = unread (fail-open). */
export function situationBlock(dir: string, map: LiaisonMap | null = loadLiaisonMap(), o: { recipe?: boolean } = {}): string {
  try {
    const s = JSON.parse(readFileSync(join(dir, SITUATION_FILE), 'utf8')) as Situation;
    if (!s || typeof s.at !== 'string' || !s.targets) return '';
    const { lastInstallLine } = require('../stage-ledger/rail.js') as typeof import('../stage-ledger/rail.js');
    const install = lastInstallLine(s.lastInstall);
    const { reviewQueueLine } = require('../stage-ledger/review.js') as typeof import('../stage-ledger/review.js');
    const review = reviewQueueLine(s.reviewQueue);
    // RECIPE-REACH — the recipes for the snapshot's live signals ride the shared situation (loop-agent voice · every reader) ·
    // the OP WORLD block passes recipe:false (its own recipe lines carry them).
    let recipe = '';
    if (o.recipe !== false) try { recipe = (require('../recipe-book/live.js') as typeof import('../recipe-book/live.js')).liveRecipeReachLine({ dir }); } catch { recipe = ''; }
    const { repairLaneLine } = require('../smart-merge/repair-lane.js') as typeof import('../smart-merge/repair-lane.js');
    const repair = repairLaneLine(s.repairLane);
    const hq = (require('../../hq/standby-readiness.js') as typeof import('../../hq/standby-readiness.js')).hqStandbyLine(s.hqStandby);
    const aExec = aExecutionSituationLine(s.aExecutionKpi);
    return [situationLine(s), ...(map ? [gapLine(map, s)] : []), ...(install ? [install] : []), ...(review ? [review] : []), ...(repair ? [repair] : []), ...(hq ? [hq] : []), ...(aExec ? [aExec] : []), ...(recipe ? [recipe] : [])].join('\n');
  } catch { return ''; }
}

// ── lint (joins eln federation lint) ──────────────────────────────────────────────────────────────────────────────

export interface LiaisonLintInput {
  readonly map: LiaisonMap;
  /** addresses.yaml rows (address → forward / automation target · '' = nobody). */
  readonly deadOrForwarded: ReadonlyMap<string, string>;
  /** org-map seats (every one must resolve to an actor). */
  readonly orgSeats: readonly string[];
  /** graphs/loop-agents: address · voices · KPI name → direction · voice.per_hour_max · its L0 seat. */
  readonly loopAgents: readonly { readonly id: string; readonly address: string; readonly voices: readonly string[]; readonly kpis: Readonly<Record<string, 'at_least' | 'at_most' | null>>; readonly voicePerHour: number | null; readonly l0: string | null; readonly declaredKpis?: FlowKpiContract['declared'] }[];
  /** throughput-targets.yaml `targets` keys. */
  readonly targetKeys: readonly string[];
}
export interface LiaisonFinding { readonly level: 'error' | 'warning'; readonly code: string; readonly message: string }

export function lintLiaisonMap(i: LiaisonLintInput): LiaisonFinding[] {
  const out: LiaisonFinding[] = [];
  const err = (code: string, message: string) => out.push({ level: 'error', code, message });
  const warn = (code: string, message: string) => out.push({ level: 'warning', code, message });
  const { map } = i;
  const known = (a: string) => map.actors.has(a);
  for (const a of map.actors.values()) {
    if (i.deadOrForwarded.has(a.address)) err('liaison-alias-as-actor', `actors.${a.address}: addresses.yaml says ${a.address} is an old/dead address (→ ${i.deadOrForwarded.get(a.address) || 'nobody'}) — use the main address`);
    for (const r of [...(a.up ? [a.up] : []), ...a.side, ...a.down, ...(a.deputy ? [a.deputy] : [])]) if (!known(organId(r))) err('liaison-unknown-actor', `actors.${a.address}: ${r} is not an actor`);
    if (a.answerable !== false && a.slaMin <= 0) err('liaison-sla', `actors.${a.address}: answers (${String(a.answerable)}) but sla_min is ${a.slaMin}`);
    if (a.deputy && organId(a.deputy) === a.address) err('liaison-self-deputy', `actors.${a.address}: deputy is itself — a silent body's mail would have nowhere to go`);
    if (a.kind !== 'person' && !a.up) err('liaison-no-up', `actors.${a.address}: no up — a wait on it has nowhere to climb`);
  }
  // ELAN-ADDRESS-FROM-LEDGER B3 (TRIGGER-STEWARD-MULTILANE 3차): an addresses.yaml forward / automation target must reach a liaison
  // actor (through other rows of the book) — a row pointing at an address nobody declares sends mail into the void (12-17 실측 0건 · 거부 한 줄).
  for (const [from, target] of i.deadOrForwarded) {
    if (!target) continue;
    // r1 m3: 사슬 끝까지 따라간다 — 지도 행위자에 닿아도 그 행위자가 또 전달하면 계속 · 고리(등록 행위자끼리 포함)는 RED.
    let cur = up(target); const seen = new Set<string>([up(from)]); let loop = false;
    while (i.deadOrForwarded.get(cur)) {
      if (seen.has(cur)) { loop = true; break; }
      seen.add(cur); cur = up(i.deadOrForwarded.get(cur)!);
    }
    if (!loop && seen.has(cur) && i.deadOrForwarded.get(cur)) loop = true;
    if (loop) err('liaison-forward-unknown', `addresses.yaml ${from} → ${target}: forward loop at ${cur} — the mail circles and nobody reads it`);
    else if (!known(organId(cur))) err('liaison-forward-unknown', `addresses.yaml ${from} → ${target}: reaches ${cur || '(nobody)'}, not a liaison-map actor — the mail has no reader`);
  }
  // the up chain ends at a person (no cycle)
  for (const a of map.actors.values()) {
    const seen = new Set<string>(); let cur: Actor | undefined = a;
    while (cur?.up && !seen.has(cur.address)) { seen.add(cur.address); cur = map.actors.get(organId(cur.up)); }
    if (cur && cur.up && seen.has(cur.address)) { err('liaison-up-cycle', `actors.${a.address}: the up chain loops (${[...seen].join(' → ')})`); break; }
  }
  // loop agents ⇄ loop actors · answerable matches the voice budget · up = the agent's L0
  const loopAddr = new Map(i.loopAgents.map(l => [up(l.address), l]));
  for (const l of i.loopAgents) {
    const a = map.actors.get(organId(l.address));
    if (!a) { err('liaison-loop-missing', `loop agent ${l.id} (${l.address}) is not an actor in liaison-map.yaml`); continue; }
    if (a.kind !== 'loop') err('liaison-loop-kind', `actors.${a.address}: is loop agent ${l.id} — kind must be loop`);
    const want: Answerable | null = l.voicePerHour === null ? null : l.voicePerHour > 0 ? 'budget' : false;
    if (want !== null && a.answerable !== want) err('liaison-answerable', `actors.${a.address}: answerable ${String(a.answerable)} but agent.yaml voice.per_hour_max ${l.voicePerHour} → ${String(want)}`);
    // PIPELINE-RNR-ONE-STREAM: one intermediate step whose own up is the L0 is the ladder, not a drift (stage loops → COS → OP)
    if (l.l0 && a.up && up(l.l0) !== a.address && up(l.l0) !== a.up && map.actors.get(a.up)?.up !== up(l.l0)) warn('liaison-up-drift', `actors.${a.address}: up ${a.up} but its L0 by org is ${l.l0}`);
    for (const v of l.voices) if (map.actors.has(up(v))) err('liaison-alias-as-actor', `actors.${up(v)}: an old voice of ${l.address} — not a main address`);
    // SELF-ESCALATION-GUARD: an agent whose L0 (supervisor.duty/seat through the org) is itself escalates to itself (#292299) —
    // declare `supervisor: { liaison: up }` (L0 = this map's up) or a duty held by someone else
    if (l.l0 && up(l.l0) === a.address) err('liaison-self-escalation', `loop agent ${l.id} (${l.address}): its L0 resolves to itself — an escalation must go one step up (supervisor.liaison: up → ${a.up ?? '?'})`);
  }
  for (const a of map.actors.values()) if (a.kind === 'loop' && !loopAddr.has(a.address)) err('liaison-loop-unknown', `actors.${a.address}: kind loop but no graphs/loop-agents address ${a.address}`);
  const aliases: AliasSource = { forwards: i.deadOrForwarded as ReadonlyMap<string, string>, voices: new Map(i.loopAgents.flatMap(l => l.voices.map(v => [up(v), up(l.address)] as [string, string]))) };
  for (const s of i.orgSeats) if (!known(mainAddress(map, s, aliases))) err('liaison-org-seat', `org seat ${s} resolves to no actor in liaison-map.yaml`);
  // events
  for (const e of map.events) for (const r of [e.owner, ...e.subscribers]) if (!known(r)) err('liaison-event-actor', `events.${e.kind}: ${r} is not an actor`);
  // KPI tree
  const kt = map.kpiTree;
  if (!i.targetKeys.includes(kt.root)) err('kpi-root', `kpi_tree.root ${kt.root} is not a key of ${kt.targets}`);
  const kpisOf = (addr: string): Record<string, 'at_least' | 'at_most' | null> => {
    const l = loopAddr.get(addr); const a = map.actors.get(addr);
    return { ...(a?.kpis ?? {}), ...(l?.kpis ?? {}) };
  };
  for (const actor of map.actors.values()) {
    if (!actor.primaryKpi) continue;
    const loop = loopAddr.get(actor.address);
    const stage = kt.stages.find(row => row.owner === actor.address && row.kpi === actor.primaryKpi);
    out.push(...lintFlowKpi({
      address: actor.address, expected: actor.primaryKpi,
      declared: loop?.declaredKpis ?? [], measure: stage?.measure ?? null,
    }));
  }
  const used = new Set<string>();
  for (const st of kt.stages) {
    if (!known(st.owner)) { err('kpi-stage-owner', `kpi_tree ${st.stage}: owner ${st.owner || '(none)'} is not an actor`); continue; }
    if (!st.kpi) { err('kpi-stage-kpi', `kpi_tree ${st.stage}: exactly one owner KPI required`); continue; }
    const ks = kpisOf(st.owner);
    if (!(st.kpi in ks)) { err('kpi-owner-missing', `kpi_tree ${st.stage}: owner ${st.owner} has no KPI ${st.kpi} (agent.yaml kpis / liaison-map actors.${st.owner}.kpis) — 단계 주인 KPI 공백`); continue; }
    used.add(`${st.owner}:${st.kpi}`);
    for (const r of map.rnr.domains.get(st.stage)?.R ?? []) used.add(`${r}:${st.kpi}`); // R measures it for the A (rnr-kpi-measurer)
    const dir = ks[st.kpi];
    if (dir && (st.sign === '+') !== (dir === 'at_least')) err('kpi-sign', `kpi_tree ${st.stage}: ${st.owner}.${st.kpi} is ${dir} but the stage sign is ${st.sign} — the KPI pulls against the target`);
    if (st.want) for (const v of Object.values(st.want)) if (typeof v === 'string' && !(/^\$targets\.([a-z_]+)$/u.exec(v) && i.targetKeys.includes(v.slice(9)))) err('kpi-want', `kpi_tree ${st.stage}: want ${v} is not $targets.<key>`);
  }
  for (const d of map.rnr.domains.values()) for (const k of d.kpis) for (const a of d.A) used.add(`${a}:${k}`); // a resource domain's KPI is tied too
  for (const addr of map.actors.keys()) {
    const orphans = Object.keys(kpisOf(addr)).filter(k => !used.has(`${addr}:${k}`));
    if (orphans.length) warn('kpi-orphan', `${addr}: ${orphans.length} KPI not on the KPI tree (not tied to ${kt.root}) — ${orphans.join(', ')}`);
  }
  return out;
}

/** Read the loop agents' lint facts from graphs/loop-agents/*\/agent.yaml (address · voices · KPI directions · voice budget). */
export function readLoopAgentFacts(repoRoot: string = REPO_ROOT, l0Of: (duty: string) => string | null = () => null): LiaisonLintInput['loopAgents'] {
  const { readdirSync, existsSync } = require('node:fs') as typeof import('node:fs');
  const dir = join(repoRoot, 'graphs', 'loop-agents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap(id => {
    let y: Record<string, unknown>;
    try { y = obj(parse(readFileSync(join(dir, id, 'agent.yaml'), 'utf8'))); } catch { return []; }
    const ident = obj(y.identity); const sup = obj(y.supervisor);
    const kpis: Record<string, 'at_least' | 'at_most' | null> = {};
    for (const k of Array.isArray(y.kpis) ? y.kpis : []) { const r = obj(k); if (typeof r.name === 'string') kpis[r.name] = 'at_least' in r ? 'at_least' : 'at_most' in r ? 'at_most' : null; }
    const declaredKpis = (Array.isArray(y.kpis) ? y.kpis : []).map(obj).flatMap(kpi =>
      typeof kpi.name === 'string' ? [{ name: kpi.name, tier: typeof kpi.tier === 'string' ? kpi.tier : null }] : []);
    const ph = obj(y.voice).per_hour_max;
    // supervisor.liaison: up — the L0 is this map's up (escalationTarget) · never itself
    const l0 = sup.liaison === 'up' ? null : typeof sup.seat === 'string' ? up(sup.seat) : typeof sup.duty === 'string' ? l0Of(sup.duty) : null;
    return [{ id: String(ident.id ?? id), address: up(ident.address) || up(id), voices: list(ident.voices), kpis, declaredKpis, voicePerHour: typeof ph === 'number' ? ph : null, l0 }];
  });
}

/** GUARDIAN-CAPACITY-DOOR: the resource KPI numbers from the guardian's own snapshots — the pulse (<agentHome>/last-pulse.json:
 *  world host rows' facts.ratio · sub kpi[] ok) and the burst-lease mark node (burst-ready.json ready). Pure · unreadable = null. */
export function resourceMeasures(pulse: unknown, burst: unknown): { resLoadPerCpuMax: number | null; resSubsBreached: number | null; resBurstReady: number | null } {
  const p = pulse && typeof pulse === 'object' ? pulse as { world?: unknown; kpi?: unknown } : null;
  const ratios = Array.isArray(p?.world) ? (p!.world as Array<{ kind?: unknown; facts?: { ratio?: unknown } }>).filter(w => w?.kind === 'host' && typeof w.facts?.ratio === 'number').map(w => w.facts!.ratio as number) : [];
  const kpi = Array.isArray(p?.kpi) ? p!.kpi as Array<{ ok?: unknown }> : null;
  const b = burst && typeof burst === 'object' ? (burst as { ready?: unknown }).ready : null;
  return { resLoadPerCpuMax: ratios.length ? Math.max(...ratios) : null, resSubsBreached: kpi ? kpi.filter(k => k?.ok === false).length : null,
    resBurstReady: typeof b === 'number' ? b : null };
}
