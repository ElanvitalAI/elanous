// kit/elan-resident — a resident supervisor promoted to an Elan (DSP-TO-ELAN · 대표 12-03 11:4x «승격 바로 진행» ⊕ «DSP·수호자 둘 다
// 풀 엘란으로 빠르게»). One shared shape; an agent differs only by its agent.yaml `elan:` block and the facet its body reports.
//
// S: a v3 supervisor is rules only (plan_llm_per_hour 0). 12-03 02:24Z DSP judged «HAND-24 idle · DESKTOP-MY-APP-RUN P0 ready ·
//    HAND-18 idle · DESKTOP-SECRET-VAULT P0 ready», acted 0/0 and reported idle_hands_with_ready_cells 0 «met» — its hints had
//    gone to panes whose input was blocked, an earlier pair sat in a 45-min cooldown, and 18 new hands were outside the KPI.
// C: the rules were each right; their sum said «green» while hands idled. Nothing in the agent checks its own verdict, and no
//    judgment is asked when the rules can no longer act.
// Q: what is the smallest shared organ set that makes «the rules say done» and «the work is not done» a breach, asks one
//    budgeted judgment from a closed table, and keeps working when that judgment is unavailable?
// A: wrap the body (no new runtime): ① body organs stay the agent's own deterministic kinds · ② self-check — the body reports a
//    facet `elan: { demand, demandLine, choices }` (demand = the KPI without the rule gates: hints · cooldowns · claims in flight);
//    «KPI met but demand > target» or «breach but nothing acted» for `self_check.after_min` = a breach: the KPI is reported as
//    the demand (never a silent green) and one incident goes to the L0 with its cause · ③ brain — on that breach only, one
//    judge turn on `brain.model` (a uses.yaml grade · a route id · an ACP ref `agy:…`/`claude:…`) picks from `choices` (the
//    body's own actions on its own targets — every pick still passes the action's checks) · `brain.per_hour_max` turns/hour ·
//    no LLM / every step blocked / bad answer = the rules' plan unchanged (fail-safe) ⊕ the incident says «brain blocked» ·
//    ④ discovery (./discovery.ts) — workers from the live ledgers (seat registry rows ⊕ els panes), so new hands count.
//
// 세 얼굴: 관측 = obs.facts «엘란 자기 점검 …» ⊕ <stateRoot>/loop-agents/<id>/elan-brain.jsonl / 판단 근거 = agent.yaml `elan:` ⊕
//   the body facet / 수복과 인계 = brain picks run through the body's own actions · incident `elan-contradiction:<id>:<cause>` → L0.
// ⑤ ELAN-INTELLIGENCE-CONTRACT (./contract.ts · ./decide.ts · 대표 12-03 16:3x «엘란이 기획만큼 똑똑하지 않다») — `elan.contract`:
//    every declared KPI ends each tick in an `action` · `missing-organ` · `unobservable` record (silence / `?` = a counted
//    defect · one bus line per window) · the brain's table = the rule plan's choices ⊕ the organ registry's candidates · the
//    brain may answer «missing organ» · each pick gets an outcome the next tick and the same no-effect pick leaves the table ·
//    a budgeted periodic turn without a breach · each tick names the running build and a stale deploy raises one repair card.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { kpiOk } from '../kpi/index.js';
import type { AgentBody, BodyCtx, Observation, PlannedAction, VoiceLlm } from '../../loop-agent/runtime.js';
import {
  activationVerdict, evaluateContract, excludedPicks, outcomesPromptLines, pickOutcomes, readingLine, unobservable, valueReading,
  type BuildFacts, type ContractKpi, type ElanContractFile, type ElanContractSpec, type LastPicks, type MissingOrganRow, type PickOutcome,
} from './contract.js';

export * from './contract.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** agent.yaml `elan:` (resident Elan organs) — every number a `$policies` ref of the declaring agent. */
export interface ElanResidentSpec {
  readonly brain: {
    readonly model: string; readonly perHourMax: number; readonly timeoutSec: number; readonly picksMax: number;
    /** ELAN-INTELLIGENCE-CONTRACT: a turn without a breach every N min (0 / absent = breach only). */
    readonly periodicEveryMin?: number;
    /** pick outcomes kept and shown to the next turn (0 / absent = no outcome loop). */
    readonly outcomesKept?: number;
    /** the same pick with no effect this many times leaves the table (0 / absent = never). */
    readonly noEffectExcludeAfter?: number;
  } | null;
  readonly selfCheck: { readonly afterMin: number };
  /** ELAN-INTELLIGENCE-CONTRACT (./contract.ts) · absent = no contract (a plain resident Elan). */
  readonly contract?: ElanContractSpec | null;
}

/** The facet a body reports for the organs (absent = no organs this tick · the body runs as a plain v3 body). */
export interface ElanFacet {
  /** The KPI without the rule gates (hints · cooldowns · claims in flight) — what the world says, not what the rules allow. */
  readonly demand: number;
  readonly demandLine: string;
  /** The closed table the brain picks from: the body's own actions on its own current targets. */
  readonly choices: readonly PlannedAction[];
  /** ELAN-INTELLIGENCE-CONTRACT: the organ registry's candidates now (each organ's own targets, whatever the rule plan says). */
  readonly organChoices?: readonly PlannedAction[];
  /** the body's other declared KPIs as typed readings (the card KPI is read from obs.kpi). */
  readonly kpis?: readonly ContractKpi[];
  /** organ → why it could not act this tick (no reason = silence when its KPI is breached). */
  readonly declined?: Readonly<Record<string, string>>;
  /** a pulse body's own result per `${action}:${target}` it ran this tick (picks of the last turn included). */
  readonly pickResults?: Readonly<Record<string, { readonly ok: boolean; readonly line: string }>>;
  /** RUN-DOCTOR-FULL-ELAN (#42228): the facet's own KPI when it is not the body's primary one (run-doctor: primary = re_success_ratio ·
   *  facet = stalled hands). `value` = the rules' view on the demand's scale · the self-check judges `value`/`demand` against
   *  this target and leaves the primary KPI alone (it reports the demand in its facts and the incident — never a silent green).
   *  Absent = the primary KPI (DSP · guardian). */
  readonly kpi?: { readonly name: string; readonly value: number | null; readonly target: number; readonly dir: 'at_most' | 'at_least' };
}
/** `unobservable` = why the card KPI is null this tick (typed · absent with kpi null = the `?` defect). */
export type ElanObservation = Observation & { readonly elan?: ElanFacet; readonly unobservable?: string };

export function parseElanResident(raw: unknown, num: (v: unknown, at: string) => number | null, at = 'elan'): { spec: ElanResidentSpec | null; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw)) return { spec: null, errors: [`${at} must be a mapping { self_check · brain · contract }`] };
  for (const k of Object.keys(raw)) if (k !== 'self_check' && k !== 'brain' && k !== 'contract') errors.push(`${at}.${k}: unknown key (self_check | brain | contract)`);
  const n = (v: unknown, a: string): number => { const x = num(v, a); if (x === null || !Number.isFinite(x) || x < 0) { errors.push(`${a} must be $policies.<name> (≥ 0)`); return NaN; } return x; };
  const sc = isObj(raw.self_check) ? raw.self_check : null;
  if (!sc) errors.push(`${at}.self_check is required (an Elan checks its own verdict)`);
  const selfCheck = { afterMin: sc ? n(sc.after_min, `${at}.self_check.after_min`) : NaN };
  const b = raw.brain === undefined ? null : isObj(raw.brain) ? raw.brain : (errors.push(`${at}.brain must be a mapping { model · per_hour_max · timeout_sec · picks_max }`), null);
  const BRAIN_KEYS = ['model', 'per_hour_max', 'timeout_sec', 'picks_max', 'periodic_every_min', 'outcomes_kept', 'no_effect_exclude_after'];
  if (b) for (const k of Object.keys(b)) if (!BRAIN_KEYS.includes(k)) errors.push(`${at}.brain.${k}: unknown key (${BRAIN_KEYS.join(' | ')})`);
  const brain = b ? {
    model: s(b.model), perHourMax: n(b.per_hour_max, `${at}.brain.per_hour_max`), timeoutSec: n(b.timeout_sec, `${at}.brain.timeout_sec`), picksMax: n(b.picks_max, `${at}.brain.picks_max`),
    ...(b.periodic_every_min !== undefined ? { periodicEveryMin: n(b.periodic_every_min, `${at}.brain.periodic_every_min`) } : {}),
    ...(b.outcomes_kept !== undefined ? { outcomesKept: n(b.outcomes_kept, `${at}.brain.outcomes_kept`) } : {}),
    ...(b.no_effect_exclude_after !== undefined ? { noEffectExcludeAfter: n(b.no_effect_exclude_after, `${at}.brain.no_effect_exclude_after`) } : {}),
  } : null;
  if (brain && !brain.model) errors.push(`${at}.brain.model names a uses.yaml loop-voice grade, a route id or an ACP ref (agy:… · claude:…)`);
  let contract: ElanContractSpec | null = null;
  if (raw.contract !== undefined) {
    const c = isObj(raw.contract) ? raw.contract : null;
    if (!c) errors.push(`${at}.contract must be a mapping { organs · silence_bus_every_min · activation }`);
    else {
      for (const k of Object.keys(c)) if (!['organs', 'graph_organs', 'silence_bus_every_min', 'activation'].includes(k)) errors.push(`${at}.contract.${k}: unknown key (organs | graph_organs | silence_bus_every_min | activation)`);
      const graphOrgans: Record<string, { graph: string; file: string }> = {};
      if (c.graph_organs !== undefined) {
        if (!isObj(c.graph_organs)) errors.push(`${at}.contract.graph_organs must map organ → { graph · file }`);
        else for (const [organ, g] of Object.entries(c.graph_organs)) {
          if (!isObj(g) || !s(g.graph) || !s(g.file) || s(g.file).includes('..')) errors.push(`${at}.contract.graph_organs.${organ} needs { graph: <trigger id>, file: <path under the agent home> }`);
          else graphOrgans[organ] = { graph: s(g.graph), file: s(g.file) };
        }
      }
      const organs: Record<string, string[]> = {};
      if (!isObj(c.organs)) errors.push(`${at}.contract.organs must map each KPI to its organs (action ids) — [] = none built yet (each breach names the gap)`);
      else for (const [kpi, list] of Object.entries(c.organs)) {
        if (!Array.isArray(list) || list.some(x => !s(x))) errors.push(`${at}.contract.organs.${kpi} must be a list of action ids`);
        else organs[kpi] = list.map(x => s(x));
      }
      const a = isObj(c.activation) ? c.activation : null;
      if (!a) errors.push(`${at}.contract.activation is required { grace_min · repair_to } (each tick proves the running build)`);
      const repairTo = a ? s(a.repair_to).toUpperCase() : '';
      if (a && !repairTo) errors.push(`${at}.contract.activation.repair_to names the address of the repair card`);
      contract = { organs, ...(Object.keys(graphOrgans).length ? { graphOrgans } : {}), silenceBusEveryMin: n(c.silence_bus_every_min, `${at}.contract.silence_bus_every_min`), activationGraceMin: a ? n(a.grace_min, `${at}.contract.activation.grace_min`) : NaN, repairTo };
    }
  }
  return { spec: errors.length ? null : { brain, selfCheck, ...(contract ? { contract } : {}) }, errors };
}

/** Ports of the organs (live: ./live.ts · sims: fakes). */
export interface ElanOrganDeps {
  readonly agentId: string;
  /** The judge LLM of `model` (null = none resolvable — the rules' plan runs alone). */
  brain(model: string, timeoutMs: number): VoiceLlm | null;
  /** The agent's reason to exist (soul purpose · serves · goal) — first lines of the judge prompt. */
  readonly existence: string;
  /** One receipt line per judge turn (observation only · absent = none). */
  receipt?(row: Obj): void;
  /** ELAN-INTELLIGENCE-CONTRACT ports (absent = the contract still judges; nothing is written). */
  readonly contract?: {
    /** the per-tick contract file (KPI elan_contract_defects reads it). */
    write?(f: ElanContractFile): void;
    /** one row of the missing-organ list (deduped per hour per organ by the wrapper). */
    missing?(row: MissingOrganRow): void;
    /** one pick outcome row. */
    outcome?(row: PickOutcome & { readonly agent: string }): void;
    /** the silence line on the bus (once per window per Elan). */
    bus?(key: string, line: string): void;
  };
  /** the running build vs the deployed one (null = unknown). */
  build?(): BuildFacts | null;
  /** the activation repair card (idempotent by key) — the id, or null when it could not be written. */
  repair?(key: string, to: string, body: string): number | string | null;
}

const MARK_SINCE = 'elan:since';
const MARK_LAST_PICKS = 'elan:last-picks';
const MARK_OUTCOMES = 'elan:outcomes';
const MARK_BRAIN_AT = 'elan:brain-at';
const MARK_SILENCE_BUS = 'elan:silence-bus';
const brainMark = (now: Date): string => `elan:brain:${now.toISOString().slice(0, 13)}`;
/** The activation KPI the contract adds to every Elan with `elan.contract` (minutes a deploy has not been running · 0 = current). */
export const ELAN_BUILD_KPI = 'elan_build_stale_min';
export const ELAN_ACTIVATION_ORGAN = 'activation-repair';
const json = <T>(v: string | undefined, fallback: T): T => { try { return v ? JSON.parse(v) as T : fallback; } catch { return fallback; } };

/** Pure: the judge prompt — existence, the KPI and facts, the rules' plan and the closed choice table (⊕ outcomes · organs). */
export function elanJudgePrompt(existence: string, kpiLine: string, facts: readonly string[], causes: readonly string[], rules: readonly PlannedAction[], choices: readonly PlannedAction[], picksMax: number,
  extra: { readonly outcomes?: readonly string[]; readonly idleOrgans?: readonly string[] } = {}): { system: string; user: string } {
  return {
    system: `## 존재 이유\n${existence.trim()}\n\n## 답 형식\n오직 JSON {"picks":[{"action":"<행동>","target":"<대상>","why":"<한 줄>"}],"missing":[{"organ":"<없는 기관 이름>","why":"<한 줄>"}]} — picks 최대 ${picksMax}개. 아래 «고를 수 있는 것» 표의 (행동, 대상) 쌍만 고른다. 표 밖은 없다. 표에 이 위반을 고칠 것이 없으면 picks 는 비우고 missing 에 필요한 기관(행동) 이름과 이유를 적는다 — 효과 없던 고름을 되풀이하지 않는다.`,
    user: `## KPI\n${kpiLine}\n\n## 자기 점검 모순\n${causes.join('\n')}\n\n## 관측\n${facts.slice(0, 12).join('\n')}\n\n## 규칙이 세운 계획 (${rules.length})\n${rules.map(p => `- ${p.action} ${p.target} — ${p.why}`).join('\n') || '(없음)'}\n\n## 고를 수 있는 것\n${choices.map(p => `- ${p.action} ${p.target} — ${p.why}`).join('\n') || '(없음)'}`
      + (extra.idleOrgans?.length ? `\n\n## 지금 대상이 없는 기관\n${extra.idleOrgans.map(o => `- ${o}`).join('\n')}` : '')
      + (extra.outcomes?.length ? `\n\n## 지난 고름의 결과 (최근 ${extra.outcomes.length})\n${extra.outcomes.join('\n')}` : ''),
  };
}

const answerJson = (text: string): Obj | null => {
  const m = /\{[\s\S]*\}/u.exec(text);
  if (!m) return null;
  try { const j = JSON.parse(m[0]) as unknown; return isObj(j) ? j : null; } catch { return null; }
};

/** Pure: a judge answer → the picks inside the table (dedupe · cap) · null = unparseable. */
export function parseBrainPicks(text: string, choices: readonly PlannedAction[], picksMax: number): PlannedAction[] | null {
  const j = answerJson(text);
  const picks = j && Array.isArray(j.picks) ? j.picks : null;
  if (!picks) return null;
  const out: PlannedAction[] = [];
  for (const p of picks) {
    if (!isObj(p)) continue;
    const c = choices.find(x => x.action === s(p.action) && x.target === s(p.target));
    if (c && !out.some(o => o.action === c.action && o.target === c.target)) out.push({ action: c.action, target: c.target, why: s(p.why).slice(0, 160) || c.why });
    if (out.length >= picksMax) break;
  }
  return out;
}

/** Pure: the organs the judge says are missing (`missing: [{organ, why}]` ⊕ a pick `missing-organ:<name>`) · names become ids. */
export function parseBrainMissing(text: string): Array<{ organ: string; why: string }> {
  const j = answerJson(text);
  if (!j) return [];
  const out: Array<{ organ: string; why: string }> = [];
  const add = (organ: string, why: string): void => {
    const o = organ.trim().toLowerCase().replace(/[^a-z0-9._:-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60);
    if (o && !out.some(x => x.organ === o)) out.push({ organ: o, why: why.slice(0, 200) || 'named by the brain' });
  };
  if (Array.isArray(j.missing)) for (const m of j.missing) if (isObj(m)) add(s(m.organ), s(m.why));
  if (Array.isArray(j.picks)) for (const p of j.picks) if (isObj(p) && s(p.action).startsWith('missing-organ:')) add(s(p.action).slice('missing-organ:'.length), s(p.why));
  return out.slice(0, 5);
}

const keyOf = (p: { action: string; target: string }): string => `${p.action}:${p.target}`;

/** Wrap a body with the resident Elan organs (self-check ⊕ brain ⊕ contract). Same actions · readback · rights — nothing else changes. */
export function withElanOrgans(inner: AgentBody, spec: ElanResidentSpec, deps: ElanOrganDeps): AgentBody {
  let picks: PlannedAction[] = []; let brainTag = '';
  return {
    ...inner,
    async observe(ctx: BodyCtx): Promise<Observation> {
      picks = []; brainTag = '';
      const obs = await inner.observe(ctx) as ElanObservation;
      const f = obs.elan;
      if (!ctx.state || (!f && !spec.contract)) return obs;
      if (f && (f.kpi ? f.kpi.value : obs.kpi) === null && !spec.contract) return obs;
      const marks = (ctx.state.marks ??= {});
      const nowMs = ctx.now.getTime(); const at = ctx.now.toISOString();
      const facts = [...obs.facts]; const incidents = [...(obs.incidents ?? [])];
      let kpi = obs.kpi;
      const missingRows: MissingOrganRow[] = [];
      const brainSpec = spec.brain;

      // ── outcome loop: what became of the last turn's picks (done · blocked · no-effect · not-run) ──
      let outcomes = json<PickOutcome[]>(marks[MARK_OUTCOMES], []);
      const last = json<LastPicks | null>(marks[MARK_LAST_PICKS], null);
      if (last && brainSpec?.outcomesKept) {
        const got = pickOutcomes(last, { demand: f?.demand ?? null, kpi: obs.kpi, at }, ctx.state.acted, ctx.state.failStreak ?? {}, f?.pickResults ?? {});
        outcomes = [...outcomes, ...got].slice(-brainSpec.outcomesKept);
        for (const o of got) try { deps.contract?.outcome?.({ ...o, agent: deps.agentId }); } catch { /* observation */ }
        if (got.length) facts.push(`엘란 고름 결과 — ${got.map(o => `${o.key} ${o.result}`).join(' · ')}`);
      }
      delete marks[MARK_LAST_PICKS];
      if (brainSpec?.outcomesKept) marks[MARK_OUTCOMES] = JSON.stringify(outcomes); else delete marks[MARK_OUTCOMES];
      const excluded = excludedPicks(outcomes, brainSpec?.noEffectExcludeAfter ?? 0);
      for (const [k, why] of excluded) missingRows.push({ at, agent: deps.agentId, kpi: ctx.card.kpi.name, organ: k.slice(0, k.indexOf(':')), why, source: 'outcome' });
      if (excluded.size) facts.push(`엘란 표에서 뺌(효과 없음 ${brainSpec?.noEffectExcludeAfter}회) — ${[...excluded.keys()].join(' · ')}`);

      // ── the table: the rule plan's choices ⊕ the organ registry's candidates − excluded ──
      const seen = new Set<string>();
      const choices = [...(f?.choices ?? []), ...(f?.organChoices ?? [])].filter(c => { const k = keyOf(c); if (seen.has(k) || excluded.has(k)) return false; seen.add(k); return true; });
      const rules = inner.plan(obs, ctx);

      // ── ② self-check (the rules' verdict vs the world) ──
      const causes: string[] = [];
      let breachOpen = false;
      const own = f?.kpi;
      const value = own ? own.value : obs.kpi;
      const target = own ?? ctx.card.kpi; const kpiName = own?.name ?? ctx.card.kpi.name;
      if (f && value !== null) {
        const met = kpiOk(target, value) === true;
        const demandMet = kpiOk(target, f.demand) !== false;
        if (met && demandMet) delete marks[MARK_SINCE];
        else {
          marks[MARK_SINCE] ??= at;
          const since = Date.parse(marks[MARK_SINCE]!); const ageMin = (nowMs - since) / 60_000;
          // acted = one of the body's own actions ran OK since the contradiction began AND within the last after_min (a cooldown
          // keeps the old stamp · a failing action sits in failStreak — neither counts · ELAN-INTELLIGENCE-CONTRACT: with the
          // KPI = demand an act at the breach's first tick no longer hides a stall for a second window)
          const floor = Math.max(since, nowMs - spec.selfCheck.afterMin * 60_000);
          const acted = Object.entries(ctx.state.acted).some(([k, t]) => !k.startsWith('planned:') && !!inner.actions[k.slice(0, k.indexOf(':'))] && Date.parse(t) >= floor && !ctx.state.failStreak?.[k]);
          if (ageMin < spec.selfCheck.afterMin) facts.push(`엘란 자기 점검 — 수요 ${f.demand}(${f.demandLine}) · KPI ${own ? `${kpiName} ` : ''}${value} · ${Math.round(ageMin)}분째(문턱 ${spec.selfCheck.afterMin}분)`);
          else {
            if (met && !demandMet) causes.push(`kpi-met-but-demand: KPI ${own ? `${kpiName} ` : ''}${value} 충족인데 수요 ${f.demand} — ${f.demandLine}`);
            if (!acted) causes.push(`acted-0: ${Math.round(ageMin)}분 동안 행동 0 (규칙 계획 ${rules.length}${rules.length ? `: ${rules.slice(0, 3).map(keyOf).join(' · ')}` : ''})`);
            // acting = not stuck: the clock restarts (a later stall is measured from the last act, never from the first breach)
            if (!causes.length) { marks[MARK_SINCE] = at; facts.push(`엘란 자기 점검 — 수요 ${f.demand} · 행동 중`); }
            else breachOpen = true;
          }
        }
      }
      // ── ③ brain — on a breach, or periodically (budgeted · closed table · fail-safe) ──
      // the periodic clock starts at the first tick (no turn then) · a breach turn also resets it
      if (brainSpec?.periodicEveryMin && !marks[MARK_BRAIN_AT]) marks[MARK_BRAIN_AT] = at;
      const lastBrainMs = Date.parse(marks[MARK_BRAIN_AT] ?? '');
      const periodic = !breachOpen && !!f && !!brainSpec?.periodicEveryMin && Number.isFinite(lastBrainMs) && nowMs - lastBrainMs >= brainSpec.periodicEveryMin * 60_000;
      let brainLine = '두뇌 없음(선언 안 함)';
      let brainMissing: Array<{ organ: string; why: string }> = [];
      if ((breachOpen || periodic) && f && brainSpec) {
        const turnCauses = breachOpen ? causes : [`periodic: ${brainSpec.periodicEveryMin}분 주기 점검 — 위반 없이 추세를 본다 (수요 ${f.demand} · ${f.demandLine})`];
        const declared = Object.values(spec.contract?.organs ?? {}).flat();
        const idleOrgans = [...new Set(declared)].filter(o => !choices.some(c => c.action === o));
        if (!choices.length && !idleOrgans.length) brainLine = '두뇌 — 고를 것 없음(표 비어 있음)';
        else {
          const used = Number(marks[brainMark(ctx.now)] ?? 0);
          if (used >= brainSpec.perHourMax) brainLine = `두뇌 예산 소진 ${used}/${brainSpec.perHourMax}(시간)`;
          else {
            marks[brainMark(ctx.now)] = String(used + 1); marks[MARK_BRAIN_AT] = at;
            let llm: VoiceLlm | null = null; try { llm = deps.brain(brainSpec.model, brainSpec.timeoutSec * 1000); } catch { llm = null; }
            if (!llm) brainLine = `두뇌 막힘(${brainSpec.model} 없음) — 규칙 경로만`;
            else {
              const q = elanJudgePrompt(deps.existence, `${kpiName} ${value ?? '?'} (수요 ${f.demand})`, obs.facts, turnCauses, rules, choices, brainSpec.picksMax,
                { outcomes: outcomesPromptLines(outcomes, brainSpec.outcomesKept ?? 0), idleOrgans });
              try {
                const out = await llm.complete(q.system, q.user);
                const got = parseBrainPicks(out.text, choices, brainSpec.picksMax);
                brainMissing = parseBrainMissing(out.text);
                for (const m of brainMissing) missingRows.push({ at, agent: deps.agentId, kpi: ctx.card.kpi.name, organ: m.organ, why: m.why, source: 'brain' });
                if (got === null) brainLine = `두뇌 답 형식 밖(${out.model}) — 규칙 경로만`;
                else {
                  picks = got.filter(p => !rules.some(r => keyOf(r) === keyOf(p))); brainTag = out.model;
                  brainLine = `두뇌 ${out.model}${periodic ? '(주기)' : ''} 고름 ${picks.length}${picks.length ? `: ${picks.map(keyOf).join(' · ')}` : ''}${brainMissing.length ? ` · 없는 기관 ${brainMissing.map(m => m.organ).join('·')}` : ''}`;
                }
                try { deps.receipt?.({ at, agent: deps.agentId, model: out.model, runtime: out.runtime, causes: turnCauses, picks: got, ...(brainMissing.length ? { missing: brainMissing } : {}), ...(periodic ? { periodic } : {}), ...(out.trail?.length ? { trail: out.trail } : {}) }); } catch { /* receipts are observation */ }
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                brainLine = `두뇌 막힘(${msg.slice(0, 80)}) — 규칙 경로만`;
                // ELAN-BRAIN-ROUTE-COOLDOWN: a blocked turn is a receipt too (model null · why) — never only a status line.
                try { deps.receipt?.({ at, agent: deps.agentId, model: null, blocked: msg.slice(0, 600), causes: turnCauses, picks: [], ...(periodic ? { periodic } : {}) }); } catch { /* receipts are observation */ }
              }
            }
          }
        }
        if (periodic) facts.push(`엘란 주기 판단 — ${brainLine}`);
      } else if (breachOpen && f && brainSpec && !f.choices.length) brainLine = '두뇌 — 고를 것 없음(표 비어 있음)';
      if (picks.length && brainSpec?.outcomesKept) marks[MARK_LAST_PICKS] = JSON.stringify({ at, demand: f?.demand ?? null, kpi: obs.kpi, picks: picks.map(keyOf) } satisfies LastPicks);
      if (breachOpen && f) {
        facts.push(`엘란 자기 점검 위반 — ${causes.join(' · ')} · ${brainLine}`);
        // the facet's own KPI leaves the primary one alone (another quantity) · the demand is in the facts and the incident
        kpi = own ? obs.kpi : Math.max(value!, f.demand);
        incidents.push({ key: `elan-contradiction:${deps.agentId}:${causes.map(c => c.slice(0, c.indexOf(':'))).join('+')}`, owner: ctx.card.supervisor,
          detail: `[${ctx.card.address} · 엘란 자기 점검] ${causes.join(' · ')} · ${brainLine} · 시작 ${marks[MARK_SINCE]}`, refs: [`loop:${deps.agentId}`] });
      }

      // ── ⑤ the contract: every declared KPI → action · missing-organ · unobservable (silence / `?` = defect) ──
      const c = spec.contract;
      if (c) {
        let build: BuildFacts | null = null; try { build = deps.build?.() ?? null; } catch { build = null; }
        const act = activationVerdict(build, nowMs, c.activationGraceMin);
        facts.push(act.line);
        const repairActs: Array<{ action: string; target: string; via: 'acted' }> = [];
        const declined: Record<string, string> = { ...(f?.declined ?? {}) };
        if (act.state === 'stale') {
          const markKey = `elan:repair:${act.deployedSha}`;
          if (!deps.repair) declined[ELAN_ACTIVATION_ORGAN] = 'no repair port in this runtime';
          else if (marks[markKey]) repairActs.push({ action: ELAN_ACTIVATION_ORGAN, target: act.deployedSha, via: 'acted' });
          else {
            let id: number | string | null = null;
            try { id = deps.repair(`elan-activation:${deps.agentId}:${act.deployedSha}`, c.repairTo, `[${ctx.card.address} · 엘란 활성 증명] 배포 ${act.deployedSha.slice(0, 10)} 가 ${Math.round(act.ageMin)}분째 이 프로세스에서 돌지 않는다 (${act.line}) — 그 런타임(넥서스·맥박)을 재기동해 새 빌드를 올린다 · 문턱 ${c.activationGraceMin}분 · ${deps.agentId}`); } catch { id = null; }
            if (id === null) declined[ELAN_ACTIVATION_ORGAN] = 'repair card could not be written';
            else { marks[markKey] = at; repairActs.push({ action: ELAN_ACTIVATION_ORGAN, target: act.deployedSha, via: 'acted' }); facts.push(`활성 복구 카드 → ${c.repairTo} (#${id})`); }
          }
        }
        const kpis: ContractKpi[] = [
          { name: ctx.card.kpi.name, dir: ctx.card.kpi.dir, target: ctx.card.kpi.target, reading: obs.kpi !== null ? valueReading(obs.kpi) : obs.unobservable ? unobservable(obs.unobservable) : null },
          ...(f?.kpis ?? []),
          { name: ELAN_BUILD_KPI, dir: 'at_most', target: c.activationGraceMin, reading: act.state === 'unknown' ? unobservable(act.line) : valueReading(act.state === 'stale' ? Math.round(act.ageMin) : 0) },
        ];
        const organs = { ...c.organs, [ELAN_BUILD_KPI]: [ELAN_ACTIVATION_ORGAN] };
        const available = new Set([...Object.keys(inner.actions), ...(deps.repair ? [ELAN_ACTIVATION_ORGAN] : [])]);
        // an organ whose every candidate left the table after no effect = excluded (it moves nothing now)
        const excludedOrgans: Record<string, string> = {};
        for (const [k, why] of excluded) { const o = k.slice(0, k.indexOf(':')); if (!choices.some(x => x.action === o)) excludedOrgans[o] = why; }
        const acts = [
          ...rules.map(r => ({ action: r.action, target: r.target, via: 'rules' as const })),
          ...picks.map(p => ({ action: p.action, target: p.target, via: 'brain' as const })),
          ...Object.entries(ctx.state.acted).filter(([k, t]) => t === at && !k.startsWith('planned:')).map(([k]) => ({ action: k.slice(0, k.indexOf(':')), target: k.slice(k.indexOf(':') + 1), via: 'acted' as const })),
          ...repairActs,
        ];
        const v = evaluateContract({ organs }, { kpis, acts, available, declined, brainMissing, excluded: excludedOrgans });
        const named = [...new Set(v.records.flatMap(r => (r.kind === 'missing-organ' ? [r.organ] : [])))];
        facts.push(`${v.line}${named.length ? ` · 없는 기관 ${named.join('·')}` : ''}`);
        for (const k of kpis) if (k.reading?.kind === 'unobservable') facts.push(`KPI ${k.name} ${readingLine(k.reading)}`);
        for (const r of v.records) if (r.kind === 'missing-organ' && !missingRows.some(m => m.organ === r.organ && m.kpi === r.kpi)) missingRows.push({ at, agent: deps.agentId, kpi: r.kpi, organ: r.organ, why: r.why, source: r.source });
        try {
          deps.contract?.write?.({ at, agent: deps.agentId, build: build?.runningSha ?? 'unknown', records: v.records,
            kpi: { defects: v.defects, silence: v.counts.silence, blind: v.counts.blind, missing_organs: v.counts.missingOrgan, actions: v.counts.action, unobservable: v.counts.unobservable, observation_defects: v.observationDefects.length } });
        } catch { /* the file is a reading */ }
        if (v.defects > 0) {
          const lastBus = Date.parse(marks[MARK_SILENCE_BUS] ?? '');
          if (!Number.isFinite(lastBus) || nowMs - lastBus >= c.silenceBusEveryMin * 60_000) {
            marks[MARK_SILENCE_BUS] = at;
            const what = v.records.flatMap(r => (r.kind === 'silence' ? [`${r.kpi} 위반인데 기관 ${r.organs.join('·')} 침묵`] : r.kind === 'blind' ? [`${r.kpi} 값도 이유도 없음(?)`] : []));
            what.push(...v.observationDefects.map(d => `${d.kpi} 관측원 장애: ${d.reason}`));
            const line = `[${ctx.card.address} · 엘란 계약 결함 ${v.defects}] ${what.join(' · ')} — 계약: 위반은 행동 또는 없는 기관, 관측 불가는 이유`;
            incidents.push({ key: `elan-contract-defect:${deps.agentId}`, owner: ctx.card.supervisor, detail: line, refs: [`loop:${deps.agentId}`] });
            try { deps.contract?.bus?.(`elan-contract-defect:${deps.agentId}:${at.slice(0, 13)}`, line); } catch { /* the bus is a reading */ }
          }
        }
      }
      // missing-organ rows: one per (kpi, organ) per hour (the list OP turns into cells)
      for (const m of missingRows) {
        const mk = `elan:mo:${m.kpi}:${m.organ}`;
        if (marks[mk] === at.slice(0, 13)) continue;
        marks[mk] = at.slice(0, 13);
        try { deps.contract?.missing?.(m); } catch { /* the list is observation */ }
      }
      return { ...obs, kpi, facts, ...(incidents.length ? { incidents } : {}) };
    },
    plan(obs, ctx): readonly PlannedAction[] {
      const rules = inner.plan(obs, ctx);
      return [...rules, ...picks.filter(p => !rules.some(r => keyOf(r) === keyOf(p))).map(p => ({ ...p, why: `[두뇌 ${brainTag}] ${p.why}` }))];
    },
  };
}

/** Receipt writer: <stateRoot>/loop-agents/<id>/elan-brain.jsonl. */
export const elanBrainReceiptsPath = (stateRoot: string, agent: string): string => join(stateRoot, 'loop-agents', agent, 'elan-brain.jsonl');
export function fileReceipt(stateRoot: string, agent: string): (row: Obj) => void {
  return (row) => { const p = elanBrainReceiptsPath(stateRoot, agent); mkdirSync(dirname(p), { recursive: true }); appendFileSync(p, `${JSON.stringify(row)}\n`); };
}
