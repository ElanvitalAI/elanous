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
  activationVerdict, BODYLESS_LINT, bodylessOrgans, ELAN_RX_LADDER_ORGAN, evaluateContract, excludedPicks, kpiBreached, outcomesPromptLines, pickOutcomes,
  readingLine, routeBodyless, unobservable, valueReading, versionDriftMetric,
  type BuildFacts, type ContractKpi, type ElanContractFile, type LastPicks, type MissingOrganRow, type PickOutcome, type VersionDriftMetric,
} from './contract.js';
import type { ElanResidentSpec } from './spec.js';
import { blindKpiStep, type LadderPort } from './ladder.js';
import { runThinkingTick, THINK_ENABLED_DEFAULT, type ThinkScoreSummary } from './think.js';

export * from './contract.js';
export * from './think.js';
export { parseElanResident, type ElanResidentSpec } from './spec.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The facet a body reports for the organs (absent = no organs this tick · the body runs as a plain v3 body). */
export interface ElanFacet {
  /** Listed walks have already run their rules before this decision. */
  readonly listed?: boolean;
  /** The KPI without the rule gates (hints · cooldowns · claims in flight) — what the world says, not what the rules allow. */
  readonly demand: number;
  readonly demandLine: string;
  /** The closed table the brain picks from: the body's own actions on its own current targets. */
  readonly choices: readonly PlannedAction[];
  /** ELAN-INTELLIGENCE-CONTRACT: the organ registry's candidates now (each organ's own targets, whatever the rule plan says). */
  readonly organChoices?: readonly PlannedAction[];
  /** the body's other declared KPIs as typed readings (the card KPI is read from obs.kpi). */
  readonly kpis?: readonly ContractKpi[];
  /** Source timestamp for the primary KPI, when supplied by its reader. */
  readonly primaryObservedAt?: string;
  /** organ → why it could not act this tick (no reason = silence when its KPI is breached). */
  readonly contradiction?: string;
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
export type ElanObservation = Observation & {
  readonly elan?: ElanFacet;
  readonly unobservable?: string;
  readonly versionDrift?: VersionDriftMetric;
};

/** Ports of the organs (live: ./live.ts · sims: fakes). */
export interface ElanOrganDeps {
  readonly agentId: string;
  /** Shared federation facts, read anew for each observation. */
  organization?(now: Date): string;
  /** The judge LLM of `model` (null = none resolvable — the rules' plan runs alone). */
  brain(model: string, timeoutMs: number): (VoiceLlm & { readonly pending?: VoiceLlm | null }) | null;
  /** The agent's reason to exist (soul purpose · serves · goal) — first lines of the judge prompt. */
  readonly existence: string;
  /** One receipt line per judge turn (observation only · absent = none). */
  receipt?(row: Obj): void;
  /** ELAN-DECISION-TEMPLATE — the addresses an owner may name (the liaison-map actors) · absent = the address shape only. */
  owners?(): readonly string[];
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
    /** ELAN-BODYLESS-ORGAN-RUNTIME: the shared prescription ladder (kit/elan-resident/ladder.ts) — a breached KPI whose organs have no
     *  body here and a blind KPI open one owned row there · absent = no rows (the contract still names the organ as missing). */
    ladder?: LadderPort;
    /** the producer (an address) of a KPI's reading — the owner of a «관측 결함» row · null / absent = policy ownerless. */
    measureOwner?(kpi: string): string | null;
    /** the contract lint card (`contract-bodyless-organ` · idempotent by key · to COS) — the id, or null when not written. */
    lint?(key: string, to: string, body: string): number | string | null;
  };
  /** the running build vs the deployed one (null = unknown). */
  build?(): BuildFacts | null;
  /** Aggregate startup facts for the resident components in this state root. */
  versionDrift?(component: string, build: BuildFacts | null): VersionDriftMetric;
  /** Component name used in the aggregate; absent keeps the agent id. */
  readonly versionDriftComponent?: string;
  /** PRESCRIPTION-TO-OWNER-KPI ①: the stage lines this Elan owns in graphs/policies/pipeline-check.yaml, read against the check's last
   *  reading (kit/pipeline-check/owner-contract) — null / absent = it owns no stage. Breached lines are the brain's causes. */
  stageContract?(now: Date): StageContractPort | null;
  /** the activation repair card (idempotent by key) — the id, or null when it could not be written. */
  repair?(key: string, to: string, body: string): number | string | null;
  /** ORGAN-THINKING-TICK: single-pass thinking stage config (disabled by default until ≥80% on 20 cases). */
  readonly think?: {
    readonly enabled?: boolean;
    readonly readOnly?: boolean;
    readonly scoreSummary?: ThinkScoreSummary | null;
    readonly liaisonMap?: import('../liaison/index.js').LiaisonMap | null;
  };
}

/** The owner contract as the organs read it (kit/pipeline-check/owner-contract OwnerContract — structural, no import). */
export interface StageContractPort {
  readonly rows: ReadonlyArray<{ readonly kpi: ContractKpi; readonly breached: boolean | null }>;
  /** «contract-breach: 계약 위반 — …» per broken line. */
  readonly breaches: readonly string[];
  readonly line: string;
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
  extra: { readonly outcomes?: readonly string[]; readonly idleOrgans?: readonly string[]; readonly organization?: string; readonly laddered?: readonly string[] } = {}): { system: string; user: string } {
  return {
    system: `## 존재 이유\n${existence.trim()}\n\n## 답 형식\n오직 JSON {"picks":[{"action":"<행동>","target":"<대상>","why":"<한 줄>"}],"missing":[{"organ":"<없는 기관 이름>","why":"<한 줄>","owner":"<주인>","due":"<기한>"}],"nothing":"<할 일이 없는 이유>"} — picks 최대 ${picksMax}개. 아래 «고를 수 있는 것» 표의 (행동, 대상) 쌍만 고른다. 표 밖은 없다. 표에 이 위반을 고칠 것이 없으면 picks 는 비우고, 지금 할 일이 없으면 nothing 에 이유 한 줄을, 꼭 필요한 기관(행동)이 정말 없을 때만 missing 에 이름과 이유를 적는다 — 효과 없던 고름을 되풀이하지 않는다.\n\n${ELAN_DECISION_CONTRACT}`,
    user: `## KPI\n${kpiLine}\n\n## 자기 점검 모순\n${causes.join('\n')}\n\n## 관측\n${facts.slice(0, 12).join('\n')}\n\n## 규칙이 세운 계획 (${rules.length})\n${rules.map(p => `- ${p.action} ${p.target} — ${p.why}`).join('\n') || '(없음)'}\n\n## 고를 수 있는 것\n${choices.map(p => `- ${p.action} ${p.target} — ${p.why}`).join('\n') || '(없음)'}`
      + (extra.organization ? `\n\n${extra.organization}` : '')
      + (extra.idleOrgans?.length ? `\n\n## 지금 대상이 없는 기관\n${extra.idleOrgans.map(o => `- ${o}`).join('\n')}` : '')
      + (extra.laddered?.length ? `\n\n## 처방 사다리에 오른 위반 (주인·기한 있음 — 같은 이름을 없는 기관으로 다시 적지 않는다)\n${extra.laddered.map(o => `- ${o}`).join('\n')}` : '')
      + (extra.outcomes?.length ? `\n\n## 지난 고름의 결과 (최근 ${extra.outcomes.length})\n${extra.outcomes.join('\n')}` : ''),
  };
}

/** ELAN-DECISION-TEMPLATE (DIRECTOR-BRAIN-PARITY) — the decision template of the director turn, in the judge's JSON shape: a «missing»
 *  organ is a decision too, so it carries its owner (an action body that builds or covers it) and its due. */
export const ELAN_DECISION_CONTRACT = '결정 템플릿: picks 가 비면 둘 중 하나다. ① "nothing" — 고칠 대상이 지금 없거나, 이미 주인이 맡았거나, 기다리면 되는 때. 이름을 지어내지 말고 이것을 고른다(정상 답). ② missing — 이때 missing 의 각 항목에 "owner"(행동 몸이 있는 자리·기관 — 이 기관을 만들거나 대행할 주인)와 "due"(KST 기한)를 반드시 적는다. picks 0 ⊕ nothing 없음 ⊕ owner/due 없는 missing = 결정 아님(반려 · 감독에게 결정 요청 카드) — 같은 이름을 되풀이하지 않는다.';

/** Allowed shapes (not a placeholder blacklist): an address · a time · an organ id. */
const ADDRESS = /^[A-Z][A-Z0-9_-]{1,31}$/u;
const ORGAN_ID = /^[a-z0-9][a-z0-9._:-]{1,59}$/u;
/** `HH:MM` (⊕ `KST`) or an ISO date-time — a due that parses into a clock. */
export function parseDue(v: string): boolean {
  const t = v.trim().replace(/\s*KST$/iu, '');
  const hm = /^(\d{1,2}):(\d{2})$/u.exec(t);
  if (hm) return Number(hm[1]) < 24 && Number(hm[2]) < 60;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(t) && Number.isFinite(Date.parse(t));
}
const organId = (v: string): string => v.trim().toLowerCase().replace(/[^a-z0-9._:-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 60);
/** A template placeholder (`<due>` · `{owner}` · `[기관]`) is rejected before any normalisation. */
const PLACEHOLDER = /[<>{}[\]]/u;
const validOrgan = (raw: string): boolean => !PLACEHOLDER.test(raw) && ORGAN_ID.test(organId(raw));

export interface ElanDecisionVerdict {
  readonly valid: boolean;
  /** picks · nothing (no missing organ ⊕ a stated reason: a valid answer) · missing-owned (every missing = organ id ⊕ known owner ⊕ parsed due) · no-action-no-owner · unparseable */
  readonly kind: 'picks' | 'nothing' | 'missing-owned' | 'no-action-no-owner' | 'unparseable';
  /** the organs (ids) the answer left without a valid owner/due — `(이름 없음)` for a nameless one */
  readonly missingWithoutOwner: readonly string[];
}

/** Pure: the judge answer under the decision template. `picksInTable` = the picks that survived the closed table (parseBrainPicks).
 *  `owners` = the addresses an owner may name (the liaison-map actors). Absent or empty = the owner cannot be verified, and an
 *  unverified owner is never accepted (OP 12-19: owner map unreadable = no decision). */
export function judgeElanDecision(answer: string, picksInTable: number, owners?: readonly string[] | null): ElanDecisionVerdict {
  const j = answerJson(answer);
  if (!j) return { valid: false, kind: 'unparseable', missingWithoutOwner: [] };
  if (picksInTable > 0) return { valid: true, kind: 'picks', missingWithoutOwner: [] };
  const known = new Set((owners ?? []).map(o => o.toUpperCase()));
  const okOwner = (v: unknown): boolean => { const raw = s(v).trim(); const o = raw.toUpperCase(); return !PLACEHOLDER.test(raw) && ADDRESS.test(o) && known.has(o); };
  const okDue = (v: unknown): boolean => !PLACEHOLDER.test(s(v)) && parseDue(s(v));
  const missing = Array.isArray(j.missing) ? j.missing.filter(isObj) : [];
  if (!missing.length && nothingReason(j)) return { valid: true, kind: 'nothing', missingWithoutOwner: [] };
  const without: string[] = [];
  for (const m of missing) {
    const raw = s(m.organ);
    const named = validOrgan(raw);
    if (!named || !okOwner(m.owner) || !okDue(m.due)) without.push(named ? organId(raw) : '(이름 없음)');
  }
  if (missing.length && !without.length) return { valid: true, kind: 'missing-owned', missingWithoutOwner: [] };
  return { valid: false, kind: 'no-action-no-owner', missingWithoutOwner: [...new Set(without)] };
}

/** The stated reason of a «nothing to do» answer · a template placeholder is none. */
const nothingReason = (j: Obj): string => { const why = s(j.nothing).trim(); return PLACEHOLDER.test(why) ? '' : why.slice(0, 200); };
const answerJson = (text: string): Obj | null => {
  const m = /\{[\s\S]*\}/u.exec(text);
  if (!m) return null;
  try { const j = JSON.parse(m[0]) as unknown; return isObj(j) ? j : null; } catch { return null; }
};

/** Pure: a judge answer → the picks inside the table (dedupe · cap) · null = unparseable. */
export function parseBrainPicks(text: string, choices: readonly PlannedAction[], picksMax: number, rejected?: string[]): PlannedAction[] | null {
  const j = answerJson(text);
  const picks = j && Array.isArray(j.picks) ? j.picks : null;
  if (!picks) return null;
  const out: PlannedAction[] = [];
  for (const p of picks) {
    if (!isObj(p)) { rejected?.push('Rejected malformed pick'); continue; }
    const action = s(p.action), target = s(p.target);
    const c = choices.find(x => x.action === action && x.target === target);
    const reason = !c ? 'outside the action table' : out.some(o => o.action === action && o.target === target)
      ? 'duplicate pick' : out.length >= picksMax ? 'pick limit reached' : null;
    if (reason) rejected?.push(`Rejected ${action}:${target} — ${reason}`);
    else if (c) out.push({ action, target, why: s(p.why).slice(0, 160) || c.why });
  }
  return out;
}

/** Pure: the organs the judge says are missing (`missing: [{organ, why}]` ⊕ a pick `missing-organ:<name>`) · names become ids. */
export function parseBrainMissing(text: string): Array<{ organ: string; why: string; owner?: string; due?: string }> {
  const j = answerJson(text);
  if (!j) return [];
  const out: Array<{ organ: string; why: string; owner?: string; due?: string }> = [];
  const add = (organ: string, why: string, owner = '', due = ''): void => {
    const o = validOrgan(organ) ? organId(organ) : '';
    const own = !PLACEHOLDER.test(owner) && ADDRESS.test(owner.trim().toUpperCase()) ? owner.trim().toUpperCase() : '';
    const by = !PLACEHOLDER.test(due) && parseDue(due) ? due.trim().slice(0, 40) : '';
    if (o && !out.some(x => x.organ === o)) out.push({ organ: o, why: why.slice(0, 200) || 'named by the brain', ...(own ? { owner: own } : {}), ...(by ? { due: by } : {}) });
  };
  if (Array.isArray(j.missing)) for (const m of j.missing) if (isObj(m)) add(s(m.organ), s(m.why), s(m.owner), s(m.due));
  if (Array.isArray(j.picks)) for (const p of j.picks) if (isObj(p) && s(p.action).startsWith('missing-organ:')) add(s(p.action).slice('missing-organ:'.length), s(p.why));
  return out.slice(0, 5);
}

const keyOf = (p: { action: string; target: string }): string => `${p.action}:${p.target}`;

/** Wrap a body with the resident Elan organs (self-check ⊕ brain ⊕ contract). Same actions · readback · rights — nothing else changes. */
/** ELAN-BODYLESS-ORGAN-RUNTIME (review r1b–r1d): the KPIs an Elan WITHOUT a contract is judged on, by source — the card's primary KPI
 *  (obs.kpi) · the facet's own KPI · facet KPIs · its stage lines. Not deduped: a name read by several sources is judged on all of them. */
export function contractlessKpis(card: { readonly kpi: { readonly name: string; readonly dir: 'at_most' | 'at_least'; readonly target: number } }, obs: ElanObservation,
  f: ElanFacet | undefined, stage: StageContractPort | null): Array<ContractKpi & { readonly src: 'card' | 'facet' | 'facet-kpis' | 'stage' }> {
  const read = (v: number | null, why?: string) => (v !== null ? valueReading(v) : why ? unobservable(why) : null);
  return [
    { name: card.kpi.name, dir: card.kpi.dir, target: card.kpi.target, reading: read(obs.kpi, obs.unobservable), src: 'card' as const },
    ...(f?.kpi ? [{ name: f.kpi.name, dir: f.kpi.dir, target: f.kpi.target, reading: read(f.kpi.value), src: 'facet' as const }] : []),
    ...(f?.kpis ?? []).map(k => ({ ...k, src: 'facet-kpis' as const })), ...(stage?.rows.map(r => ({ ...r.kpi, src: 'stage' as const })) ?? []),
  ];
}
/** The ladder sweep's read: a stage line wins (the stage rows are what the stage ladder rows verify on), then facet KPIs, the facet's own
 *  KPI, the card — the first source of that name that has a value. */
export const sweepRead = (list: ReadonlyArray<ContractKpi & { readonly src?: string }>) => (name: string): number | null => {
  const order = ['stage', 'facet-kpis', 'facet', 'card', undefined];
  for (const src of order) { const r = list.find(x => x.name === name && x.src === src)?.reading; if (r?.kind === 'value') return r.value; }
  return null;
};
/** One blind-pass entry per name: blind when ANY source of that name is blind (unknown is red) · the value = the sweep read. */
export function blindEntries(list: ReadonlyArray<ContractKpi & { readonly src?: string }>, isBlind: (k: ContractKpi & { readonly src?: string }) => boolean): Array<{ k: ContractKpi; blind: boolean; value: number | null }> {
  const names = [...new Set(list.map(k => k.name))]; const value = sweepRead(list);
  return names.map(n => { const all = list.filter(k => k.name === n); const b = all.find(isBlind); return { k: b ?? all[0]!, blind: !!b, value: value(n) }; });
}

export function withElanOrgans(inner: AgentBody, spec: ElanResidentSpec, deps: ElanOrganDeps): AgentBody {
  let picks: PlannedAction[] = []; let brainTag = '';
  return {
    ...inner,
    async observe(ctx: BodyCtx): Promise<Observation> {
      picks = []; brainTag = '';
      const observed = await inner.observe(ctx) as ElanObservation;
      const organization = deps.organization?.(ctx.now);
      const obs = organization ? { ...observed, facts: [organization, ...observed.facts] } : observed;
      const f = obs.elan;
      if (!ctx.state) return obs;
      // Without an elan_contract policy keep the original idle table and "not built" records.
      const ladderPort = deps.contract?.ladder?.hasPolicy === false ? undefined : deps.contract?.ladder;
      // Existing rows still need verification and handoff after the policy is removed; do not open new rows.
      const existingPort = ladderPort ?? (deps.contract?.ladder && { ...deps.contract.ladder, open: () => null });
      if (!f && !spec.contract) {
        // no facet, no contract: the organ pass does not run — but a card KPI with no value still opens its «관측 결함» row (review r1c)
        const port = existingPort;
        if (!port) return obs;
        let st0: StageContractPort | null = null;
        try { st0 = deps.stageContract?.(ctx.now) ?? null; } catch { st0 = null; }
        const list = contractlessKpis(ctx.card, obs as ElanObservation, undefined, st0);
        const lines: string[] = [];
        try {
          const marks0 = (ctx.state.marks ??= {});
          const entries = blindEntries(list.filter(k => k.src === 'card'), k => k.reading?.kind !== 'value');
          for (const e of entries) {
            let owner: string | null = null; if (e.blind) { try { owner = deps.contract?.measureOwner?.(e.k.name) ?? null; } catch { owner = null; } }
            lines.push(...blindKpiStep(port, marks0, { agent: deps.agentId, kpi: e.k.name, dir: e.k.dir, target: e.k.target, blind: e.blind, value: e.value, owner, why: readingLine(e.k.reading) }, ctx.now));
          }
          for (const st of port.sweep(deps.agentId, sweepRead(list), ctx.now, new Set(entries.filter(e => e.blind).map(e => e.k.name)))) lines.push(`처방 사다리 ${st.to === 'verified' ? '확인' : st.to === 'handoff' ? `상향 → ${st.actor}` : st.to} — ${st.id}`);
        } catch { /* the ledger is observation */ }
        return lines.length ? { ...obs, facts: [...obs.facts, ...lines] } : obs;
      }
      // PRESCRIPTION-TO-OWNER-KPI ①: the stage contract this Elan owns (pipeline-check.yaml) — read every tick, never copied into agent.yaml
      let stage: StageContractPort | null = null;
      try { stage = deps.stageContract?.(ctx.now) ?? null; } catch { stage = null; }
      if (f && (f.kpi ? f.kpi.value : obs.kpi) === null && !spec.contract && !stage?.breaches.length) {
        // ELAN-BODYLESS-ORGAN-RUNTIME ②: an Elan without a contract whose KPI has no value still opens its «관측 결함» row (review r1)
        const port = existingPort;
        if (!port) return obs;
        const list = contractlessKpis(ctx.card, observed, f, stage);
        const lines: string[] = [];
        try {
          const marks0 = (ctx.state.marks ??= {});
          const isBlind = (k: ContractKpi & { src?: string }) => k.reading === null || (k.reading.kind === 'unobservable' && (k.src === 'card' || k.src === 'facet'));
          const entries = blindEntries(list, isBlind);
          for (const e of entries) {
            let owner: string | null = null; if (e.blind) { try { owner = deps.contract?.measureOwner?.(e.k.name) ?? null; } catch { owner = null; } }
            lines.push(...blindKpiStep(port, marks0, { agent: deps.agentId, kpi: e.k.name, dir: e.k.dir, target: e.k.target, blind: e.blind, value: e.value, owner, why: readingLine(e.k.reading) }, ctx.now));
          }
          // the sweep reads the real values (a recovered stage line verifies here, never climbs on a null read) · a still-blind name never verifies
          for (const st of port.sweep(deps.agentId, sweepRead(list), ctx.now, new Set(entries.filter(e => e.blind).map(e => e.k.name)))) lines.push(`처방 사다리 ${st.to === 'verified' ? '확인' : st.to === 'handoff' ? `상향 → ${st.actor}` : st.to} — ${st.id}`);
        } catch { /* the ledger is observation */ }
        return lines.length ? { ...obs, facts: [...obs.facts, ...lines] } : obs;
      }
      const marks = (ctx.state.marks ??= {});
      const nowMs = ctx.now.getTime(); const at = ctx.now.toISOString();
      const facts = [...obs.facts]; const incidents = [...(obs.incidents ?? [])];
      if (stage) facts.push(stage.line);
      let kpi = obs.kpi;
      const missingRows: MissingOrganRow[] = [];
      const brainSpec = spec.brain;

      // ── outcome loop: what became of the last turn's picks (done · blocked · no-effect · not-run) ──
      let outcomes = json<PickOutcome[]>(marks[MARK_OUTCOMES], []);
      const last = json<LastPicks | null>(marks[MARK_LAST_PICKS], null);
      if (last && (f?.listed || brainSpec?.outcomesKept)) {
        const got = pickOutcomes(last, { demand: f?.demand ?? null, kpi: obs.kpi, at, kpiDir: ctx.card.kpi.dir }, ctx.state.acted, ctx.state.failStreak ?? {}, f?.pickResults ?? {});
        if (brainSpec?.outcomesKept) outcomes = [...outcomes, ...got].slice(-brainSpec.outcomesKept);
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
      const rules = inner.plan(observed, ctx);

      // ── ② self-check (the rules' verdict vs the world) ──
      const causes: string[] = [];
      let breachOpen = false;
      const own = f?.kpi;
      const value = own ? own.value : obs.kpi;
      const target = own ?? ctx.card.kpi; const kpiName = own?.name ?? ctx.card.kpi.name;
      if (f && value !== null) {
        const met = kpiOk(target, value) === true;
        const demandMet = kpiOk(target, f.demand) !== false;
        if (met && demandMet) { delete marks[MARK_SINCE]; delete marks['elan:since-kpi']; }
        else {
          if (marks['elan:since-kpi'] !== undefined && marks['elan:since-kpi'] !== kpiName) delete marks[MARK_SINCE];
          marks['elan:since-kpi'] = kpiName;
          marks[MARK_SINCE] ??= at;
          const since = Date.parse(marks[MARK_SINCE]!); const ageMin = (nowMs - since) / 60_000;
          // acted = one of the body's own actions ran OK since the contradiction began AND within the last after_min (a cooldown
          // keeps the old stamp · a failing action sits in failStreak — neither counts · ELAN-INTELLIGENCE-CONTRACT: with the
          // KPI = demand an act at the breach's first tick no longer hides a stall for a second window)
          // A listed act at the opening boundary has now been idle for the full interval.
          // A starved schedule runs ticks further apart than the window: then the previous tick's acts are the latest ones there can be
          // (12-22 DSP: 19 acts 20 min ago read «82분 동안 행동 0» and climbed toward the CEO).
          const windowFrom = nowMs - spec.selfCheck.afterMin * 60_000 + (f.listed ? 1 : 0);
          const lastTick = Date.parse(ctx.state.lastTickAt ?? '');
          const floor = Math.max(since, lastTick < windowFrom - 1 ? lastTick : windowFrom);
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
      if (f?.contradiction) {
        causes.push(f.contradiction);
        breachOpen = true;
      }
      // a broken stage line is a breach of this Elan's own contract — the brain takes a breach turn (never «periodic · no breach»)
      if (stage?.breaches.length) { causes.push(...stage.breaches); breachOpen = true; }
      // ── ELAN-BODYLESS-ORGAN-RUNTIME: a contract organ this body cannot run is linted once (card to COS) and never shown to the brain
      // as an «idle organ» (12-19: TC scale-dispatch named missing 98 min · acted 0) — its KPI rides the prescription ladder (⑤) ──
      const available = new Set([...Object.keys(inner.actions), ...(deps.repair ? [ELAN_ACTIVATION_ORGAN] : [])]);
      const bodyless = new Set(bodylessOrgans(spec.contract?.organs ?? {}, available));
      // hidden from the brain only where the ladder carries the KPI — no ladder port = the old contract (idle list · missing rows) intact
      const hidden: ReadonlySet<string> = ladderPort ? bodyless : new Set<string>();
      // a stage line this Elan owns that is broken rides the ladder before the brain turn (a contract or not — RUN-DOCTOR has none) ·
      // the brain sees the row (owner · due) instead of naming the stage as a missing organ (12-19 «implement» · «conductor_feature_queue»)
      const laddered: string[] = [];
      if (existingPort && stage) for (const r of stage.rows) {
        // a stage KPI the contract maps to an organ this body runs is that organ's (review r1) — only an organless line rides the ladder
        if ((spec.contract?.organs[r.kpi.name] ?? []).some(o => !bodyless.has(o))) continue;
        try {
          if (r.breached === true && ladderPort) {
            const row = ladderPort.open({ kind: 'bodyless', agent: deps.agentId, kpi: r.kpi.name, actor: ctx.card.address, dir: r.kpi.dir, target: r.kpi.target,
              symptom: `${r.kpi.name} ${readingLine(r.kpi.reading)} (목표 ${r.kpi.dir === 'at_most' ? '≤' : '≥'} ${r.kpi.target}) — 단계 계약 줄 · 이 KPI 를 움직일 기관이 이 몸에 없다` }, ctx.now);
            if (row) { laddered.push(`${r.kpi.name} → ${row.actor} (${row.id})`); if (row.fresh) facts.push(`처방 사다리 — ${r.kpi.name} → ${row.actor} (${row.id})`); }
          } else if (r.breached === false) existingPort.close(deps.agentId, 'bodyless', r.kpi.name, `${r.kpi.name} ${readingLine(r.kpi.reading)} meets the stage contract`, ctx.now);
        } catch { /* the ledger is observation */ }
      }
      // an Elan without a contract (no ⑤ pass) sweeps its rows here — the climb never waits on a contract it does not have
      const clKpis = !spec.contract ? contractlessKpis(ctx.card, observed, f, stage) : [];
      if (existingPort && !spec.contract) {
        try {
          const valueOf = sweepRead(clKpis);
          const clBlind = new Set(blindEntries(clKpis, k => k.reading === null || (k.reading.kind === 'unobservable' && (k.observationDefect === true || k.src === 'card' || k.src === 'facet'))).filter(e => e.blind).map(e => e.k.name));
          for (const st of existingPort.sweep(deps.agentId, valueOf, ctx.now, clBlind)) facts.push(`처방 사다리 ${st.to === 'verified' ? '확인' : st.to === 'handoff' ? `상향 → ${st.actor}` : st.to} — ${st.id}`);
        } catch { /* the ledger is observation */ }
      }
      /** the blind pass over a KPI list: null · a broken source · the primary KPI unobservable = blind (a typed, known absence is not) */
      // grouped by name (blindEntries): a name blind in any source is blind — a later value of the same name never closes its row
      const blindPass = (list: readonly ContractKpi[]): string[] => {
        if (!existingPort) return [];
        const out: string[] = [];
        for (const e of blindEntries(list, k => k.reading === null || (k.reading.kind === 'unobservable' && (k.observationDefect === true || k.name === ctx.card.kpi.name)))) {
          let owner: string | null = null;
          if (e.blind) { try { owner = deps.contract?.measureOwner?.(e.k.name) ?? null; } catch { owner = null; } }
          try { out.push(...blindKpiStep(existingPort, marks, { agent: deps.agentId, kpi: e.k.name, dir: e.k.dir, target: e.k.target, blind: e.blind, value: e.value, owner, why: readingLine(e.k.reading) }, ctx.now)); }
          catch { /* the ledger is observation */ }
        }
        return out;
      };
      // an Elan without a contract (no ⑤ pass) runs the blind pass on its own KPI ⊕ facet KPIs ⊕ stage lines here
      if (existingPort && !spec.contract) {
        const isBlind = (k: ContractKpi & { src?: string }) => k.reading === null || (k.reading.kind === 'unobservable' && (k.observationDefect === true || k.src === 'card' || k.src === 'facet'));
        for (const e of blindEntries(clKpis, isBlind)) {
          let owner: string | null = null; if (e.blind) { try { owner = deps.contract?.measureOwner?.(e.k.name) ?? null; } catch { owner = null; } }
          try { facts.push(...blindKpiStep(existingPort, marks, { agent: deps.agentId, kpi: e.k.name, dir: e.k.dir, target: e.k.target, blind: e.blind, value: e.value, owner, why: readingLine(e.k.reading) }, ctx.now)); }
          catch { /* the ledger is observation */ }
        }
      }
      for (const o of bodyless) {
        const mk = `elan:bodyless:${o}`;
        if (marks[mk]) continue;
        const line = `[${ctx.card.address} · 엘란 계약 lint ${BODYLESS_LINT}] 계약 organs 가 «${o}» 를 선언했지만 이 몸에는 그 행동(몸 노드)이 없다 — 두뇌 표·대기 기관에서 뺐고 그 KPI 는 처방 사다리(주인 → GUARDIAN → OP)로 간다 · 몸을 붙이거나 계약에서 빼 달라 · ${deps.agentId}`;
        let id: number | string | null = null;
        try { id = deps.contract?.lint?.(`${BODYLESS_LINT}:${deps.agentId}:${o}`, 'COS', line) ?? null; } catch { id = null; }
        facts.push(`엘란 계약 lint ${BODYLESS_LINT} ${o}${id !== null ? ` → COS (#${id})` : ''}`);
        if (id !== null || !deps.contract?.lint) marks[mk] = at;
      }
      // ── ③ brain — on a breach, or periodically (budgeted · closed table · fail-safe) ──
      // the periodic clock starts at the first tick (no turn then) · a breach turn also resets it
      if (brainSpec?.periodicEveryMin && !marks[MARK_BRAIN_AT]) marks[MARK_BRAIN_AT] = at;
      const lastBrainMs = Date.parse(marks[MARK_BRAIN_AT] ?? '');
      const periodic = !breachOpen && !!f && !!brainSpec?.periodicEveryMin && Number.isFinite(lastBrainMs) && nowMs - lastBrainMs >= brainSpec.periodicEveryMin * 60_000;
      let turnFailure: 'blocked' | 'empty' | undefined;
      let brainLine = '두뇌 없음(선언 안 함)';
      let brainMissing: Array<{ organ: string; why: string; owner?: string; due?: string }> = [];
      if ((breachOpen || periodic) && f && brainSpec) {
        const turnCauses = breachOpen ? causes : [`periodic: ${brainSpec.periodicEveryMin}분 주기 점검 — 위반 없이 추세를 본다 (수요 ${f.demand} · ${f.demandLine})`];
        const declared = Object.values(spec.contract?.organs ?? {}).flat();
        const idleOrgans = [...new Set(declared)].filter(o => !hidden.has(o) && !choices.some(c => c.action === o));
        // A breach still needs a supervised decision when the executable table is empty.  Do not
        // short-circuit the turn here: an ownerless `missing` (or a non-JSON answer) must reach
        // the decision handoff, where the supervisor card and receipt make the gap visible.
        // Only a periodic, non-breach check may be skipped when there is nothing to ask about.
        if (!choices.length && !idleOrgans.length && !breachOpen) brainLine = '두뇌 — 고를 것 없음(표 비어 있음)';
        else {
          const used = Number(marks[brainMark(ctx.now)] ?? 0);
          let brain: ReturnType<ElanOrganDeps['brain']> = null;
          try { brain = deps.brain(brainSpec.model, brainSpec.timeoutSec * 1000); } catch { /* unavailable */ }
          const pending = brain?.pending;
          if (!pending && used >= brainSpec.perHourMax) brainLine = `두뇌 예산 소진 ${used}/${brainSpec.perHourMax}(시간)`;
          else {
            if (!pending) { marks[brainMark(ctx.now)] = String(used + 1); marks[MARK_BRAIN_AT] = at; }
            const llm = pending ?? brain;
            if (!llm) {
              turnFailure = 'blocked';
              brainLine = `두뇌 막힘(${brainSpec.model} 없음) — 규칙 경로만`;
              if (f.listed) try { deps.receipt?.({ at, agent: deps.agentId, model: null, blocked: 'Brain unavailable', causes: turnCauses, picks: [] }); } catch { /* observation */ }
            } else {
              const q = elanJudgePrompt(deps.existence, `${kpiName} ${value ?? '?'} (수요 ${f.demand})`, observed.facts, turnCauses, rules, choices, brainSpec.picksMax,
                { outcomes: outcomesPromptLines(outcomes, brainSpec.outcomesKept ?? 0), idleOrgans, organization, laddered });
              try {
                const out = await llm.complete(q.system, q.user);
                const rejected: string[] = [];
                const got = parseBrainPicks(out.text, choices, brainSpec.picksMax, rejected);
                if (rejected.length && got?.length) facts.push(...rejected);
                let noDecision: { kind: string; organs: readonly string[]; reason?: string } | null = null;
                // a bodyless organ the brain still names is the lint's (one card) and the ladder's — never a missing row again
                brainMissing = parseBrainMissing(out.text).filter(m => !hidden.has(m.organ));
                for (const m of brainMissing) missingRows.push({ at, agent: deps.agentId, kpi: ctx.card.kpi.name, organ: m.organ, why: m.why, source: 'brain' });
                if (got === null) brainLine = `두뇌 답 형식 밖(${out.model}) — 규칙 경로만`;
                else {
                  picks = got.filter(p => !rules.some(r => keyOf(r) === keyOf(p))); brainTag = out.model;
                  brainLine = `두뇌 ${out.model}${periodic ? '(주기)' : ''} 고름 ${picks.length}${picks.length ? `: ${picks.map(keyOf).join(' · ')}` : ''}${got.length > picks.length ? ` · 규칙이 이미 세운 것 ${got.length - picks.length}` : ''}${brainMissing.length ? ` · 없는 기관 ${brainMissing.map(m => `${m.organ}${m.owner ? `(주인 ${m.owner}${m.due ? ` · ${m.due}` : ''})` : ''}`).join('·')}` : ''}`;
                }
                // ELAN-DECISION-TEMPLATE — on a breach turn the answer owes a decision: picks in the table, or every missing organ with
                // a known owner (action body) ⊕ a due. Anything else (an unparseable answer included) is no decision: rejected on the
                // line and carded to the supervisor once per organ per hour — never repeated tick after tick. A periodic check without
                // a breach may rightly pick nothing.
                let owners: readonly string[] | undefined;
                try { owners = deps.owners?.(); } catch { owners = undefined; }
                const verdict = judgeElanDecision(out.text, got?.length ?? 0, owners);
                // OP 12-19 (#48144 r1b): the owner map unreadable (absent · empty · threw) = the judgement is HELD — no card, no
                // unverified owner accepted, the receipt says why. An unparseable answer needs no owner map and is judged as is.
                const ownerMapUnreadable = !owners?.length && verdict.kind !== 'picks' && verdict.kind !== 'nothing' && verdict.kind !== 'unparseable';
                if (!verdict.valid && breachOpen && ownerMapUnreadable) {
                  brainLine += ' · 결정 판정 보류(owner-map-unreadable)';
                  noDecision = { kind: 'held', reason: 'owner-map-unreadable', organs: [] };
                } else if (!verdict.valid && breachOpen) {
                  const organs = verdict.missingWithoutOwner.length ? verdict.missingWithoutOwner : [verdict.kind === 'unparseable' ? '(답 형식 밖)' : '(없음)'];
                  brainLine += ` · 결정 무효(${verdict.kind === 'unparseable' ? '답 형식 밖' : `주인·기한 없음: ${organs.join('·')}`})`;
                  // One card per breach per day, naming every organ. The brain invents a new name for the same gap almost every turn
                  // (12-20..22: 239 names in 221 GUARDIAN turns), so a card per name was a new mail each time (402 in two days).
                  const day = at.slice(0, 10);
                  const breach = [...new Set(turnCauses.map(c => c.slice(0, c.indexOf(':') > 0 ? c.indexOf(':') : 40)))].sort().join('+');
                  const mark = `elan-no-decision:${deps.agentId}:${breach}:${day}`;
                  for (const k of Object.keys(marks)) if (k.startsWith(`elan-no-decision:${deps.agentId}:`) && !k.endsWith(`:${day}`)) delete marks[k];
                  // the store dedupes by key too: a retry after a crash between the card and the mark writes no second card
                  if (deps.repair && !marks[mark]) {
                    let id: number | string | null = null;
                    try {
                      id = deps.repair(mark, ctx.card.supervisor, `[${ctx.card.address} · 엘란 결정 무효] 두뇌(${out.model})가 ${verdict.kind === 'unparseable' ? '판정 답 형식 밖을 냈다' : `고를 것 0 · 없는 기관 ${organs.join(' · ')} 를 주인(행동 몸)·기한 없이 냈다`} — 위반 ${breach} · 이 위반을 맡을 주인·기한을 정해 달라 (같은 위반은 하루 한 번만 올린다) · ${deps.agentId}`);
                    } catch { id = null; }
                    if (id !== null) { marks[mark] = at; facts.push(`엘란 결정 무효 카드 ${organs.join('·')} → ${ctx.card.supervisor} (#${id})`); }
                  }
                  noDecision = { kind: verdict.kind, organs };
                }
                if (verdict.kind === 'nothing') brainLine += ` · 할 일 없음: ${nothingReason(answerJson(out.text) ?? {})}`;
                else if (!got?.length && !brainMissing.length) {
                  turnFailure = 'empty';
                  brainLine += ` · ${rejected[0] ?? (got ? 'Brain returned no action' : 'Invalid brain response')}`;
                }
                try { deps.receipt?.({ at, agent: deps.agentId, ...(rejected.length ? { rejected } : {}), model: out.model, runtime: out.runtime, causes: turnCauses, picks: got, ...(brainMissing.length ? { missing: brainMissing } : {}), ...(noDecision ? { noDecision } : {}), ...(verdict.kind === 'nothing' ? { nothing: nothingReason(answerJson(out.text) ?? {}) } : {}), ...(periodic ? { periodic } : {}), ...(out.trail?.length ? { trail: out.trail } : {}) }); } catch { /* receipts are observation */ }
              } catch (e) {
                const msg = e instanceof Error ? e.message : String(e);
                turnFailure = 'blocked';
                brainLine = `두뇌 막힘(${msg.slice(0, 80)}) — 규칙 경로만`;
                // ELAN-BRAIN-ROUTE-COOLDOWN: a blocked turn is a receipt too (model null · why) — never only a status line.
                try { deps.receipt?.({ at, agent: deps.agentId, model: null, blocked: msg.slice(0, 600), causes: turnCauses, picks: [], ...(periodic ? { periodic } : {}) }); } catch { /* receipts are observation */ }
              }
            }
          }
        }
        if (periodic) facts.push(`엘란 주기 판단 — ${brainLine}`);
      } else if (breachOpen && f && brainSpec && !f.choices.length) brainLine = '두뇌 — 고를 것 없음(표 비어 있음)';
      if (picks.length && (f?.listed || brainSpec?.outcomesKept)) marks[MARK_LAST_PICKS] = JSON.stringify({ at, demand: f?.demand ?? null, kpi: obs.kpi, picks: picks.map(keyOf) } satisfies LastPicks);
      if (breachOpen && f) {
        facts.push(`엘란 자기 점검 위반 — ${causes.join(' · ')} · ${brainLine}`);
        // the facet's own KPI leaves the primary one alone (another quantity) · the demand is in the facts and the incident
        kpi = own ? obs.kpi : Math.max(value!, f.demand);
        // A failed listed turn explains inactivity. Preserve independent KPI contradictions.
        const report = f.listed && turnFailure ? causes.filter(c => !c.startsWith('acted-0:')) : causes;
        if (f.listed && turnFailure === 'blocked') incidents.push({ key: `elan-brain-blocked:${deps.agentId}`, owner: ctx.card.supervisor,
          detail: brainLine, refs: [`loop:${deps.agentId}`] });
        const readings = [
          { name: ctx.card.kpi.name, reading: obs.kpi === null ? null : valueReading(obs.kpi), observedAt: f.primaryObservedAt },
          ...(f.kpis ?? []),
        ].map(k => `${k.name} ${readingLine(k.reading)} (measured ${k.observedAt ?? 'unknown'})`).join(' · ');
        if (report.length) incidents.push({ key: `elan-contradiction:${deps.agentId}:${report.map(c => c.slice(0, c.indexOf(':'))).join('+')}`, owner: ctx.card.supervisor,
          detail: `[${ctx.card.address} · 엘란 자기 점검] ${readings} · ${report.join(' · ')} · ${brainLine} · 시작 ${marks[MARK_SINCE]}`, refs: [`loop:${deps.agentId}`] });
      }
      if (f && (turnFailure === 'blocked' || !!f.contradiction || Object.keys(f.declined ?? {}).length > 0)) {
        const blockedReason = f.contradiction || (turnFailure === 'blocked' ? brainLine : Object.entries(f.declined ?? {}).map(([k, v]) => `${k}: ${v}`).join('; '));
        const thinkRes = await runThinkingTick(
          {
            organ: ctx.card.address || deps.agentId.toUpperCase(),
            kpi: kpiName,
            blockedReason,
            facts: observed.facts,
            stateKey: `${at.slice(0, 13)}:${blockedReason.slice(0, 80)}`,
            readOnly: deps.think?.readOnly ?? false,
            enabled: deps.think?.enabled ?? THINK_ENABLED_DEFAULT,
            scoreSummary: deps.think?.scoreSummary ?? null,
          },
          {
            brain: timeoutMs => (brainSpec ? deps.brain(brainSpec.model, timeoutMs) : null),
            liaisonMap: deps.think?.liaisonMap,
            marks,
            now: () => ctx.now,
            receipt: deps.receipt,
          },
        );
        if (thinkRes.status !== 'disabled') {
          facts.push(thinkRes.reportLine);
          if (thinkRes.status === 'ok' && !thinkRes.readOnly && thinkRes.judgment === 'escalate') {
            incidents.push({
              key: `elan-think-escalate:${deps.agentId}`,
              owner: thinkRes.targetOwner,
              detail: thinkRes.reportLine,
              refs: [`loop:${deps.agentId}`],
            });
          }
        }
      }

      // ── ⑤ the contract: every declared KPI → action · missing-organ · unobservable (silence / `?` = defect) ──
      const c = spec.contract;
      let aggregateDrift: VersionDriftMetric | undefined;
      if (c) {
        let build: BuildFacts | null = null; try { build = deps.build?.() ?? null; } catch { build = null; }
        const componentDrift = versionDriftMetric(build ? [{ component: deps.versionDriftComponent ?? deps.agentId, ...build }] : [{ component: deps.versionDriftComponent ?? deps.agentId, runningSha: null, startedAtMs: null, deployedSha: null, deployedAtMs: null }]);
        aggregateDrift = deps.versionDrift?.(deps.versionDriftComponent ?? deps.agentId, build) ?? componentDrift;
        facts.push(componentDrift.line, ...componentDrift.startupLines);
        if (aggregateDrift.line !== componentDrift.line) facts.push(aggregateDrift.line);
        if (aggregateDrift.startupLines.length !== componentDrift.startupLines.length) facts.push(...aggregateDrift.startupLines);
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
          ...(stage?.rows.map(r => r.kpi) ?? []),
          { name: ELAN_BUILD_KPI, dir: 'at_most', target: c.activationGraceMin, reading: act.state === 'unknown' ? unobservable(act.line) : valueReading(act.state === 'stale' ? Math.round(act.ageMin) : 0) },
        ];
        // ELAN-BODYLESS-ORGAN-RUNTIME: bodyless organs leave the contract · a KPI that named only those rides the ladder organ
        // (no ladder port in this runtime = the old contract: the organ is named missing «not built» — honest, never silently dropped)
        const ladder = ladderPort;
        // this Elan's own ladder rows, swept on this tick's readings: verify holds → verified · due passed → the next rung
        if (existingPort) {
          try {
            // the last source of that name with a value (the stage lines come last — a stage row verifies on the stage value)
            const valueOf = (name: string): number | null => { const r = [...kpis].reverse().find(x => x.name === name && x.reading?.kind === 'value')?.reading; return r?.kind === 'value' ? r.value : null; };
            const blindNow = new Set(blindEntries(kpis.filter(k => k.name !== ELAN_BUILD_KPI), k => k.reading === null || (k.reading.kind === 'unobservable' && (k.observationDefect === true || k.name === ctx.card.kpi.name))).filter(e => e.blind).map(e => e.k.name));
            for (const st of existingPort.sweep(deps.agentId, valueOf, ctx.now, blindNow)) facts.push(`처방 사다리 ${st.to === 'verified' ? '확인' : st.to === 'handoff' ? `상향 → ${st.actor}` : st.to} — ${st.id}`);
          } catch { /* the ledger is observation */ }
        }
        const routed: { organs: Record<string, readonly string[]>; routed: string[] } = ladder ? routeBodyless(c.organs, bodyless) : { organs: { ...c.organs }, routed: [] };
        // a KPI with no organ at all (a stage line this Elan owns · a KPI declared `[]`) rides the same ladder — 12-19 DSP named the stage
        // KPI conductor_feature_queue and RUN-DOCTOR the stage «implement» as «missing organs» every turn (decision rejected · act 0)
        if (ladder) for (const k of kpis) if (k.name !== ELAN_BUILD_KPI && !(routed.organs[k.name] ?? []).length) { routed.organs[k.name] = [ELAN_RX_LADDER_ORGAN]; routed.routed.push(k.name); }
        const organs = { ...routed.organs, [ELAN_BUILD_KPI]: [ELAN_ACTIVATION_ORGAN] };
        if (ladder) available.add(ELAN_RX_LADDER_ORGAN);
        const ladderActs: Array<{ action: string; target: string; via: 'acted' }> = [];
        for (const name of routed.routed) {
          const k = kpis.find(x => x.name === name);
          if (!k) continue;
          const br = kpiBreached(k);
          if (br === false && ladder) { try { if (ladder.close(deps.agentId, 'bodyless', name, `${name} ${readingLine(k.reading)} meets its target`, ctx.now)) facts.push(`처방 사다리 닫음 — ${name} 회복`); } catch { /* the ledger is observation */ } }
          if (br !== true) continue;
          if (!ladder) continue;
          let row: ReturnType<LadderPort['open']> = null;
          try {
            row = ladder.open({ kind: 'bodyless', agent: deps.agentId, kpi: name, actor: ctx.card.address, dir: k.dir, target: k.target,
              symptom: `${name} ${readingLine(k.reading)} (목표 ${k.dir === 'at_most' ? '≤' : '≥'} ${k.target}) — ${(c.organs[name] ?? []).length ? `계약 기관 ${c.organs[name]!.join('·')} 은 이 몸에 없다(${BODYLESS_LINT})` : '이 KPI 를 움직일 기관이 계약에 없다'}` }, ctx.now);
          } catch { row = null; }
          if (!row) { declined[ELAN_RX_LADDER_ORGAN] = 'ladder row not written (graphs/policies/elan-ledger.yaml elan_contract absent or refused)'; continue; }
          ladderActs.push({ action: ELAN_RX_LADDER_ORGAN, target: row.id, via: 'acted' });
          if (row.fresh) facts.push(`처방 사다리 — ${name} → ${row.actor} (${row.id})`);
        }
        // ELAN-BODYLESS-ORGAN-RUNTIME ②: a KPI with no value never ends the tick quietly — one «관측 결함» row to its measure producer
        // (ownerless → policy) · blind N ticks → one rung up (retried until it lands) · a value again → the row closes
        if (existingPort) facts.push(...blindPass(kpis.filter(k => k.name !== ELAN_BUILD_KPI)));
        // an organ whose every candidate left the table after no effect = excluded (it moves nothing now)
        const excludedOrgans: Record<string, string> = {};
        for (const [k, why] of excluded) { const o = k.slice(0, k.indexOf(':')); if (!choices.some(x => x.action === o)) excludedOrgans[o] = why; }
        const acts = [
          ...rules.map(r => ({ action: r.action, target: r.target, via: 'rules' as const })),
          ...picks.map(p => ({ action: p.action, target: p.target, via: 'brain' as const })),
          ...Object.entries(ctx.state.acted).filter(([k, t]) => t === at && !k.startsWith('planned:')).map(([k]) => ({ action: k.slice(0, k.indexOf(':')), target: k.slice(k.indexOf(':') + 1), via: 'acted' as const })),
          ...repairActs,
          ...ladderActs,
        ];
        const v = evaluateContract({ organs }, { kpis, acts, available, declined, brainMissing, excluded: excludedOrgans });
        const named = [...new Set(v.records.flatMap(r => (r.kind === 'missing-organ' ? [r.organ] : [])))];
        facts.push(`${v.line}${named.length ? ` · 없는 기관 ${named.join('·')}` : ''}`);
        for (const k of kpis) if (k.reading?.kind === 'unobservable') facts.push(`KPI ${k.name} ${readingLine(k.reading)}`);
        for (const r of v.records) if (r.kind === 'missing-organ' && !missingRows.some(m => m.organ === r.organ && m.kpi === r.kpi)) missingRows.push({ at, agent: deps.agentId, kpi: r.kpi, organ: r.organ, why: r.why, source: r.source });
        try {
          deps.contract?.write?.({ at, agent: deps.agentId, build: build?.runningSha ?? 'unknown', records: v.records,
            kpi: { defects: v.defects, silence: v.counts.silence, blind: v.counts.blind, missing_organs: v.counts.missingOrgan, actions: v.counts.action, unobservable: v.counts.unobservable, observation_defects: v.observationDefects.length },
            versionDrift: aggregateDrift,
            versionDriftComponent: versionDriftMetric(build ? [{ component: deps.versionDriftComponent ?? deps.agentId, ...build }] : [{ component: deps.versionDriftComponent ?? deps.agentId, runningSha: null, startedAtMs: null, deployedSha: null, deployedAtMs: null }]) });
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
      return { ...obs, kpi, facts, ...(aggregateDrift ? { versionDrift: aggregateDrift } : {}), ...(incidents.length ? { incidents } : {}) };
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
