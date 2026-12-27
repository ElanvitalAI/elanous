// kit/elan-resident/declared — the resident Elan organs for any agent.yaml with `elan.contract`, read from what the YAML already declares
// (ELAN-JUDGE-REVIEW · 대표 12-06 13:3x «판정국·리뷰 캡슐은 엘란이긴 한 거죠? 엘란 구성 정비» ⊕ «판정·리뷰 둘이 우선»).
//
// S: 12-06 only dsp · guardian · run-doctor carried `elan:`. judge-butler and review-loop scaled out through plain capsules (success
//    0.02 · 0 on the spot hosts: delta-diff-unavailable · stale head · remote 401) and nobody's contract said «my organ did not act,
//    here is why» — the capsule fail streak reached the run doctor as one incident, the agents themselves stayed «초록 아님 · 침묵».
// C: the shared organs (withElanOrgans · runPulseElan) only saw the KPIs a body put in its own facet, and the judge butler's tick does
//    not even run through supervisorTick (a listed v3 body walked by kind runners) — so an `elan:` block there was inert.
// Q: with no per-agent TS, how does an agent become an Elan from its YAML alone — every contract KPI read, every scale-out run an organ
//    act or a reasoned decline, and a listed body judged by the same organs?
// A: three shared pieces. (1) `declaredFacet` — every KPI named in `elan.contract.organs` that the body did not report is read from its
//    `kpis[].from` file (a value or why not · listed.ts contractKpiReadings) ⊕ the graph organs (`elan.contract.graph_organs` files ·
//    readGraphOrgans) become acts or declines. (2) `scaleOrganRun` — the shared scale-out dispatch writes `organs/capsule-scale.json`
//    every run: signed capsules = the act, otherwise the decline names the top failure classes from the capsule receipts. (3)
//    `withDeclaredOrgans` (supervisorTick bodies · review-loop) and `runListedElan` (listed bodies · judge-butler · via runPulseElan)
//    feed both into the one wrapper. A body that reports its own facet keeps it — declared readings only fill the gaps.
//
// 세 얼굴: 관측 = <home>/elan-contract.json ⊕ organs/capsule-scale.json ⊕ elan-brain.jsonl / 판단 근거 = agent.yaml elan.contract
//   (organs · graph_organs) ⊕ kpis[].from / 수복과 인계 = a declined organ is a missing-organ row (`eln elan missing-organs`) naming the
//   capsule failure class · self-check incident → the L0 (one card a day per cause) · the capsule fail-streak incident stays the run doctor's.
import { kpiBreached } from '../kpi/index.js';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentBody, BodyCtx, Observation, PlannedAction } from '../../loop-agent/runtime.js';
import { kpiOk } from '../kpi/index.js';
import type { AgentKpi } from '../../loop-agent/v3/agent-yaml.js';
import type { ContractKpi, ElanContractSpec, GraphOrganChoice, GraphOrganFile } from './contract.js';
import { readGraphOrgans, unobservable } from './contract.js';
import type { ElanFacet, ElanObservation, ElanOrganDeps, ElanResidentSpec } from './index.js';

/** The organ id and file the shared scale-out dispatch writes (agent.yaml `elan.contract.graph_organs.<id>.file` names it). */
export const CAPSULE_ORGAN_FILE = 'organs/capsule-scale.json';
/** Graph organ runs already reported (organ → the run's at) — the same file the guardian pulse keeps. */
const SEEN_FILE = 'organs/seen.json';
const readSeen = (home: string): Record<string, string> => {
  try { const p = join(home, SEEN_FILE); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Record<string, string> : {}; } catch { return {}; }
};
/** Commit the reported runs — called only after the contract pass returned (a failed pass reports the same run again next tick). */
export function commitSeen(home: string, seen: Readonly<Record<string, string>>): void {
  if (!Object.keys(seen).length) return;
  const p = join(home, SEEN_FILE); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(seen)); renameSync(t, p);
}

/** The receipt fields the decline reads (kit/loop-scale-out CapsuleReceipt — a structural subset, no import of the executor). */
export interface CapsuleReceiptLike {
  readonly finishedAt?: string; readonly host?: string; readonly committed?: boolean; readonly signed?: boolean; readonly commitReason?: string;
  readonly doorOutcome?: { readonly ok?: boolean; readonly reason?: string; readonly summary?: string };
}

/** One failure class of a capsule receipt: the commit reason ⊕ the door's reason ⊕ the first words of its summary that name a cause. */
export function capsuleFailureClass(r: CapsuleReceiptLike): string {
  const head = [r.commitReason, r.doorOutcome?.reason].filter(Boolean).join('/') || 'failed';
  const summary = (r.doorOutcome?.summary ?? '').replace(/\s+/gu, ' ').trim();
  // a cause word beats a test tally («10 expect() calls | Ran 3 tests» says nothing about why) — the first group = the 12-06 live
  // receipts: a merged PR still queued · a cell the checklist does not know · the review round cap · a review already in flight
  const cause = /(PREGATE_PR_NOT_OPEN|없는 칸|상한 초과|already-reviewing|리뷰 결과 저장 실패|delta-diff-unavailable|stale[- ]head|401|403|unauthori[sz]ed|access rights|push-failed|timed? ?out|busy|unknown option|no such|not found|ENOENT|ECONNREFUSED|preempt\w*)/iu.exec(summary)?.[1];
  return cause ? `${head}: ${/^[A-Za-z0-9 _-]+$/u.test(cause) && cause !== 'PREGATE_PR_NOT_OPEN' ? cause.toLowerCase() : cause}` : head;
}

/** Pure: the top failure classes of the last receipts (most frequent first) — «door-failed/exit-1: 401 ×7 · …». */
export function capsuleCauseLine(receipts: readonly CapsuleReceiptLike[], top: number): string {
  const counts = new Map<string, number>();
  for (const r of receipts) if (!r.signed) { const c = capsuleFailureClass(r); counts.set(c, (counts.get(c) ?? 0) + 1); }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, Math.max(1, top)).map(([c, n]) => `${c} ×${n}`).join(' · ');
}

/** Pure: one scale-out dispatch run as a graph organ file — signed capsules = the act · otherwise the decline says why (never silence). */
export function scaleOrganRun(o: { readonly at: string; readonly executed: number; readonly signed: number; readonly failed: number; readonly queued: number;
  readonly receipts: readonly CapsuleReceiptLike[]; readonly causesTop: number }): GraphOrganFile {
  if (o.signed > 0) return { at: o.at, graph: 'loop-scale-out.dispatch', acted: [{ target: `run@${o.at}`, ok: true, line: `캡슐 서명 ${o.signed}/${o.executed} · 실패 ${o.failed} · 대기 ${o.queued}` }], declined: null };
  const causes = capsuleCauseLine(o.receipts, o.causesTop);
  const declined = o.executed > 0
    ? `캡슐 ${o.executed} 돌았고 서명 0 — ${causes || '영수 없음'}`
    : o.queued > 0 ? `대기 ${o.queued} 인데 띄운 캡슐 0 (호스트 방·예산·리뷰 cap 거절)${causes ? ` · 최근 실패 ${causes}` : ''}` : null;
  return { at: o.at, graph: 'loop-scale-out.dispatch', acted: [], declined };
}

/** Write the scale organ file under the agent home (atomic enough for one writer — the dispatch holds the agent's tick lock). */
export function writeScaleOrganFile(home: string, f: GraphOrganFile): void {
  const p = join(home, CAPSULE_ORGAN_FILE); mkdirSync(dirname(p), { recursive: true });
  const t = `${p}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(f)); renameSync(t, p);
}

/** What the declared contract adds to one tick: readings of contract KPIs the body did not report ⊕ graph organ acts / declines. */
export interface DeclaredFacet {
  readonly kpis: readonly ContractKpi[];
  /** `organ:target` → at (graph organ runs that acted and were not reported before) */
  readonly acted: Readonly<Record<string, string>>;
  readonly declined: Readonly<Record<string, string>>;
  readonly facts: readonly string[];
  /** Observation lines surfaced by fresh graph organs (carried into the brain prompt). */
  readonly organFacts?: readonly string[];
  /** Closed choice table rows surfaced by fresh graph organs. */
  readonly choices?: readonly GraphOrganChoice[];
  /** Outcomes of brain picks executed by fresh graph organs on this run. */
  readonly pickResults?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
  /** the seen map to commit once the contract pass returned (commitSeen) */
  readonly seen: Readonly<Record<string, string>>;
}

/** Read the declared contract for one tick. `skip` = KPI names already read (the card KPI · the body's own facet KPIs). */
export function declaredFacet(o: { readonly contract: ElanContractSpec; readonly kpis: readonly AgentKpi[]; readonly home: string; readonly nowMs: number;
  readonly maxAgeMin: number; readonly skip: ReadonlySet<string> }): DeclaredFacet {
  const { contractKpiReadings } = require('../../loop-agent/v3/listed.js') as typeof import('../../loop-agent/v3/listed.js');
  const named = Object.keys(o.contract.organs).filter(n => !o.skip.has(n));
  const wanted = o.kpis.filter(k => named.includes(k.name));
  // a contract KPI agent.yaml kpis[] does not declare is still reported — unobservable with its reason (never dropped · Terra #42982 r1)
  const undeclared: ContractKpi[] = named.filter(n => !wanted.some(k => k.name === n))
    .map(n => ({ name: n, dir: 'at_most' as const, target: 0, reading: unobservable(`elan.contract.organs.${n} 는 agent.yaml kpis[] 에 없다 — 읽을 KPI 선언 없음`) }));
  const kpis = [...contractKpiReadings(wanted, o.home, o.nowMs, o.maxAgeMin), ...undeclared];
  // One graph run is one act (Terra #42982 r2): a run already reported is not reported again — while no new run comes, the organ
  // says why (a reasoned decline: waiting for its next run), so a breached KPI is never silent · a stale or missing file is the
  // reader's decline · the seen map is committed by the caller only after the contract pass returned (commitSeen).
  const before = readSeen(o.home);
  const g = readGraphOrgans(o.contract.graphOrgans, o.home, o.nowMs, o.maxAgeMin, before);
  for (const organ of Object.keys(o.contract.graphOrgans ?? {})) {
    if (g.declined[organ] || Object.keys(g.acted).some(k => k.startsWith(`${organ}:`))) continue;
    if (before[organ] && before[organ] === g.seen[organ]) g.declined[organ] = `마지막 런 ${before[organ]} 은 이미 보고됨 — 다음 런 대기`;
  }
  const facts = Object.entries(g.declined).map(([organ, why]) => `엘란 기관 ${organ} 못 함 — ${why}`.slice(0, 400));
  return { kpis, acted: g.acted, declined: g.declined, facts, organFacts: g.facts, choices: g.choices, pickResults: g.pickResults, seen: g.seen };
}

/** supervisorTick bodies (review-loop …): fill the body's facet from the declared contract — the body's own readings win. Graph organs
 *  join the action table (they run in their graph, never from the plan) so the contract can count their act or decline. */
export function withDeclaredOrgans(inner: AgentBody, spec: ElanResidentSpec, o: { readonly kpis: readonly AgentKpi[]; readonly home: string; readonly maxAgeMin: number }): AgentBody {
  const c = spec.contract;
  if (!c) return inner;
  const graphOrgans = Object.keys(c.graphOrgans ?? {}).filter(g => !inner.actions[g]);
  let pending: Readonly<Record<string, string>> | null = null;
  return {
    ...inner,
    onTickEnd(ctx: BodyCtx, acted: readonly string[]) {
      try { inner.onTickEnd?.(ctx, acted); } finally { if (pending) { try { commitSeen(o.home, pending); } catch { /* reported again next tick */ } pending = null; } }
    },
    actions: { ...inner.actions, ...Object.fromEntries(graphOrgans.map(g => [g, { describe: `${g} (runs in its own graph)`, run: () => ({ ok: false, line: 'runs in its own graph, not from the plan' }) }])) },
    async observe(ctx: BodyCtx): Promise<Observation> {
      const obs = await inner.observe(ctx) as ElanObservation;
      let d: DeclaredFacet;
      try {
        d = declaredFacet({ contract: c, kpis: o.kpis, home: o.home, nowMs: ctx.now.getTime(), maxAgeMin: o.maxAgeMin,
          skip: new Set([ctx.card.kpi.name, ...(obs.elan?.kpis ?? []).map(k => k.name)]) });
      } catch (e) { return { ...obs, facts: [...obs.facts, `엘란 선언 읽기 실패 — ${String(e).slice(0, 120)}`] }; }
      pending = d.seen;
      if (ctx.state) for (const k of Object.keys(d.acted)) ctx.state.acted[k] = ctx.now.toISOString();
      const f: ElanFacet = obs.elan ?? { demand: obs.kpi ?? 0, demandLine: `${ctx.card.kpi.name} ${obs.kpi ?? '?'}`, choices: inner.plan(obs, ctx) };
      const dChoices = d.choices ?? [];
      const dPickResults = d.pickResults ?? {};
      const facet: ElanFacet = {
        ...f,
        kpis: [...(f.kpis ?? []), ...d.kpis],
        declined: { ...d.declined, ...(f.declined ?? {}) },
        ...(dChoices.length ? { organChoices: [...(f.organChoices ?? []), ...dChoices] } : {}),
        ...(Object.keys(dPickResults).length ? { pickResults: { ...dPickResults, ...(f.pickResults ?? {}) } } : {}),
      };
      return { ...obs, facts: [...obs.facts, ...d.facts, ...(d.organFacts ?? [])], elan: facet } as ElanObservation;
    },
  };
}

/** Consume a graph-refresh pick through the real graph walk, never through a graph organ's stub action.
 * A fresh receipt is required before calling the requested recovery effective. The normal tick still walks once. */
export async function runListedGraphRefresh<T>(o: {
  readonly picks: readonly { action: string; target: string }[]; readonly agentId: string;
  readonly graphOrgans: ElanContractSpec['graphOrgans']; readonly home: string; readonly nowMs: number; readonly maxAgeMin: number;
  readonly walk: () => Promise<T>;
}): Promise<{ walked: T; refreshed: boolean }> {
  const requested = o.picks.some(p => p.action === 'judge-butler-graph-refresh' && p.target === o.agentId);
  const before = requested ? readGraphOrgans(o.graphOrgans, o.home, o.nowMs, o.maxAgeMin) : null;
  const walked = await o.walk();
  const after = before && Object.keys(before.declined).some(k => before.declined[k]?.includes('last ran'))
    ? readGraphOrgans(o.graphOrgans, o.home, o.nowMs, o.maxAgeMin) : null;
  return { walked, refreshed: !!after && Object.keys(before!.declined).some(k =>
    before!.declined[k]?.includes('last ran') && !after.declined[k] && after.seen[k] !== before!.seen[k]) };
}

/** ELAN-BRAIN-RESULT-WIRING — the one pick consumer for every listed body (no per-organ branch). A declared action that names its
 *  body node (agent.yaml `actions[].node`) is run by that node's walk: the node's `acted` (else outcome ok) is the action's act this
 *  tick (`<action>:self` → at), and a queued brain pick of that action gets the node's result (ok · line) — the brain's outcome table
 *  (pickOutcomes) and the self-check «acted» test read the same rows. A pick whose action has no body node is a not-run result with
 *  its reason (never silently dropped) · the graph-refresh pick is runListedGraphRefresh's own. */
export function walkPickResults(o: {
  readonly picks: readonly { readonly action: string; readonly target: string }[];
  readonly actions: readonly { readonly id: string; readonly node?: string }[];
  readonly ran: readonly { readonly node: string; readonly outcome: string; readonly text?: string; readonly acted?: boolean; readonly picked?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>> }[];
  readonly at: string;
  /** graph organs consume their own picks inside their graph (readGraphOrgans pickResults) — not judged here */
  readonly graphOrgans?: Readonly<Record<string, unknown>>;
}): { readonly acted: Record<string, string>; readonly pickResults: Record<string, { ok: boolean; line: string }> } {
  const didAct = (node: string): { ok: boolean; line: string } => {
    const r = o.ran.find(x => x.node === node);
    if (!r) return { ok: false, line: `노드 ${node} 이번 걸음에 안 돎` };
    const ok = r.outcome === 'ok' && r.acted === true;
    const first = (r.text ?? '').split('\n')[0]?.trim().slice(0, 200) ?? '';
    return { ok, line: ok ? first || `${node} 행동` : `${node} ${r.outcome}${r.acted === false ? ' · 행동 0' : r.acted === undefined ? ' · 행동 보고 없음' : ''}${first ? ` — ${first}` : ''}` };
  };
  const acted: Record<string, string> = {};
  for (const a of o.actions) if (a.node && didAct(a.node).ok) acted[`${a.id}:self`] = o.at;
  const pickResults: Record<string, { ok: boolean; line: string }> = {};
  for (const p of o.picks) {
    if (/-graph-refresh$/.test(p.action) || (o.graphOrgans && Object.hasOwn(o.graphOrgans, p.action))) continue;
    const a = o.actions.find(x => x.id === p.action);
    const key = `${p.action}:${p.target}`;
    if (!a?.node) { pickResults[key] = { ok: false, line: `${p.action} 은 몸 노드가 없다(actions[].node) — 실행 안 됨` }; continue; }
    // r1c: only the node's own per-pick report counts — its ordinary act this tick is not the pick's outcome
    const r = o.ran.find(x => x.node === a.node);
    pickResults[key] = r?.picked?.[key] ?? { ok: false, line: r ? `${a.node} 가 고름을 다루지 않음(picked 보고 없음) — 평소 실행은 고름 결과 아님` : `노드 ${a.node} 이번 걸음에 안 돎` };
  }
  return { acted, pickResults };
}

/** A listed v3 body (judge-butler: walked by kind runners, no supervisorTick) — one organ pass after the walk through the same
 *  wrapper (runPulseElan). The primary KPI = agent.yaml kpis[0] from its file · actions = the declared `actions:` ids ⊕ the body's
 *  node ids that ran OK this walk ⊕ the graph organs. Incidents go to the L0 through `post` (one per cause per day). */
export async function runListedElan(o: {
  readonly agentId: string; readonly address: string; readonly supervisor: string; readonly stateRoot: string; readonly home: string; readonly now: Date;
  readonly spec: ElanResidentSpec; readonly kpis: readonly AgentKpi[]; readonly actions: readonly string[];
  readonly ran: readonly { readonly node: string; readonly outcome: string; readonly text?: string; readonly summary?: unknown; readonly error?: string }[];
  readonly facts?: readonly string[];
  readonly choices?: readonly PlannedAction[];
  readonly acted?: Readonly<Record<string, string>>;
  /** ELAN-BRAIN-RESULT-WIRING: the walk's results for the brain picks it consumed (walkPickResults) */
  readonly pickResults?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
  /** the picks the door took once for this tick — the yellow-hold graph organ consumes its own from these (never takes again) */
  readonly picks?: readonly PlannedAction[];
  readonly maxAgeMin: number; readonly deps: ElanOrganDeps;
  readonly post?: (key: string, to: string, body: string) => void;
}): Promise<{ kpi: number | null; facts: readonly string[]; incidents: readonly string[]; picks: readonly string[] } | null> {
  const c = o.spec.contract;
  const primary = o.kpis[0];
  if (!c || !primary) return null;
  const { contractKpiReadings } = require('../../loop-agent/v3/listed.js') as typeof import('../../loop-agent/v3/listed.js');
  const nowMs = o.now.getTime(); const at = o.now.toISOString();
  const yellowObsSpec = c.graphOrgans?.['yellow-hold-observer'];
  if (yellowObsSpec) {
    try {
      const obsPath = join(o.home, yellowObsSpec.file);
      const existing = existsSync(obsPath) ? JSON.parse(readFileSync(obsPath, 'utf8')) as { at?: string } : null;
      if (existing?.at !== at) {
        const { observeYellowHold } = await import('../../loop-agent/v3/yellow-hold-observe.js');
        await observeYellowHold({ agentId: o.agentId, graph: yellowObsSpec.graph, supervisor: o.supervisor, stateRoot: o.stateRoot, home: o.home, now: o.now, maxAgeMin: o.maxAgeMin, ...(o.picks ? { picks: o.picks } : {}) });
      }
    } catch { /* fail-open: missing file still records a declined organ rather than silence */ }
  }
  const p = contractKpiReadings([primary], o.home, nowMs, o.maxAgeMin)[0]!;
  const value = p.reading?.kind === 'value' ? p.reading.value : null;
  const d = declaredFacet({ contract: c, kpis: o.kpis, home: o.home, nowMs, maxAgeMin: o.maxAgeMin, skip: new Set([primary.name]) });
  // The incident sweep must judge every monitored row, not the primary KPI alone.
  // A failed or partial write is unknown to the reader, never a recovery.
  const readingsPath = join(o.home, 'elan-incident-readings.json');
  try {
    mkdirSync(o.home, { recursive: true });
    const tmp = `${readingsPath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ at, maxAgeMin: o.maxAgeMin, rows: [p, ...d.kpis] }));
    renameSync(tmp, readingsPath);
  } catch { try { writeFileSync(readingsPath, 'null'); } catch { /* unreadable is unknown */ } }
  // The first dashboard KPI can be healthy while another declared organ needs a decision.
  // Keep the card reading intact and use the breached contract reading for self-check only.
  const breach = kpiBreached(primary, value) ? undefined
    : d.kpis.find(k => k.reading?.kind === 'value' && kpiBreached(k, k.reading.value));
  const focus = breach?.reading?.kind === 'value' ? { name: breach.name, value: breach.reading.value, dir: breach.dir, target: breach.target } : undefined;
  const dChoices = d.choices ?? [];
  const dPickResults = { ...(o.pickResults ?? {}), ...(d.pickResults ?? {}) };
  const pickActed = Object.fromEntries(Object.entries(dPickResults).filter(([, r]) => r.ok).map(([k]) => [k, at]));
  // A stale graph receipt cannot be repaired by selecting a graph organ: those run only inside the graph.
  // Offer the graph's tick itself, and only while its receipt is older than the contract window.
  const refresh = Object.values(d.declined).some(why => /graph judge-butler last ran .* > .*m/.test(why))
    ? { action: 'judge-butler-graph-refresh', target: o.agentId, why: '오래된 judge-butler 그래프를 다시 실행하여 기관 영수를 갱신한다' }
    : null;
  const acted: Record<string, string> = { ...Object.fromEntries(Object.keys(d.acted).map(k => [k, at])), ...(o.acted ?? {}), ...pickActed };
  const declined: Record<string, string> = { ...d.declined };
  for (const r of o.ran) if (r.outcome === 'error') declined[r.node] = `노드 ${r.node} 오류 — ${(r.error ?? '').slice(0, 160)}`;
  const walkFacts = o.ran
    .filter(r => r.outcome !== 'skip')
    .map(r => (r.text ?? '').split('\n')[0]?.trim() ?? '')
    .filter(Boolean);
  const facts = [...new Set([...d.facts, ...(o.facts ?? []), ...walkFacts])].slice(0, 12);
  const organChoices: PlannedAction[] = [];
  const seenChoice = new Set<string>();
  const addChoice = (choice: PlannedAction): void => {
    const key = `${choice.action}:${choice.target}`;
    if (seenChoice.has(key)) return;
    seenChoice.add(key);
    organChoices.push(choice);
  };
  for (const choice of dChoices) addChoice(choice);
  for (const choice of o.choices ?? []) addChoice(choice);
  const graphOrganIds = new Set(Object.keys(c.graphOrgans ?? {}));
  for (const [kpiName, organs] of Object.entries(c.organs)) {
    for (const organ of organs) {
      if (graphOrganIds.has(organ) || !o.actions.includes(organ)) continue;
      addChoice({ action: organ, target: 'self', why: `${kpiName} 기관 (${organ}) 실행` });
    }
  }
  const { runPulseElan } = await import('./pulse.js');
  // A reassignment spike can be gone by the next walk. Feed the bound dispatch KPI
  // to the budgeted breach turn even when the primary organ KPI is healthy.
  const dispatch = d.kpis.find(k => c.organs[k.name]?.includes('scale-dispatch') && o.actions.includes('scale-dispatch'));
  const contradiction = dispatch?.reading?.kind === 'value' && kpiOk(dispatch, dispatch.reading.value) === false
    ? `scale-dispatch: ${dispatch.name} ${dispatch.reading.value} violates ${dispatch.dir} ${dispatch.target}` : undefined;
  const combinedFacts = [...new Set([...(d.organFacts ?? []), ...facts])];
  const mergedChoices = refresh ? [refresh, ...organChoices] : organChoices;
  const res = await runPulseElan(o.spec, o.deps, {
    agentId: o.agentId, address: o.address, supervisor: o.supervisor, now: o.now,
    kpi: { name: primary.name, target: primary.target, dir: primary.dir, unit: primary.unit },
    value, ...(p.reading?.kind === 'unobservable' ? { unobservable: p.reading.reason } : {}),
    facts: combinedFacts,
    facet: {
      ...(contradiction ? { contradiction } : {}),
      listed: true, ...(p.observedAt ? { primaryObservedAt: p.observedAt } : {}), ...(focus ? { kpi: focus } : {}),
      demand: focus?.value ?? value ?? 0, demandLine: `${focus?.name ?? primary.name} ${focus?.value ?? value ?? '?'}`, choices: mergedChoices, organChoices, kpis: d.kpis, declined,
      ...(Object.keys(dPickResults).length ? { pickResults: dPickResults } : {}),
    },
    acted,
    actions: [...new Set([...o.actions, ...Object.keys(c.graphOrgans ?? {}), ...(refresh ? [refresh.action] : [])])],
  }, o.stateRoot);
  try { commitSeen(o.home, d.seen); } catch { /* the same run is reported again next pass */ }
  const day = at.slice(0, 10);
  for (const i of res.incidents) try { o.post?.(`${i.key}:${day}`, i.owner, i.detail); } catch { /* the contract file already records it */ }
  return { kpi: res.kpi, facts: res.facts, incidents: res.incidents.map(i => i.key), picks: res.picks.map(x => `${x.action} ${x.target}`) };
}
