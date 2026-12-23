// kit/elan-organ/spec — the organ declaration (ELAN-ORGANS · 대표 12-04 00:2x «엘란끼리 군집도 · 세포가 뭉쳐서 기관을 이루듯이»).
//
// S: Elans run one at a time — a resident supervisor Elan (DSP · RUN-DOCTOR · GUARDIAN) or a task Elan (land-repair-task …). A
//    refused-PR surge, a release, one cell end to end each need several of them at once with different roles.
// C: nothing declares «these Elans form one body for this goal»: who convenes, who splits work, who reaps a dead member, who may
//    take a hand, when it ends and what it remembers. Every supervisor would write that glue itself.
// Q: one declaration that any organ uses, with no per-organ TS?
// A: graphs/loop-agents/_organs/<id>/organ.yaml (apiVersion elanous/elan-organ@1) → `parseOrganSpec` → OrganSpec. Every number is
//    a `$policies.<key>` ref resolved against the file's own `policies:` block (a bare number in a knob is refused). The body is
//    the shared engine (tick.ts); facts come from named adapters (sources.ts).
//
// 세 얼굴: 관측 = `eln elan organs` (declared organs · member resolution · phase) / 판단 근거 = organ.yaml / 수복과 인계 = a refused
//          file is listed with its errors (never silently skipped); a member whose agent/template is absent is shown unresolved.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { resolveVerb, shippedVerbCatalog, type VerbCatalog } from '../../graph-runner/verb-catalog.js';
import { parseAggregateSpec, type AggregateSpec } from './aggregate-package.js';
import { installedOrganPacks, packOrgansDir, packTemplatesDir, type InstalledOrganPack } from './organ-packs.js';
import { defaultSnapshotDir, repoLiaisonSource, type LiaisonSource, type LiaisonSourceKind } from './liaison-members.js';

export const ORGAN_API = 'elanous/elan-organ@1';
export type OrganLevel = 'shadow' | 'live' | 'off';
export type OrganMemberKind = 'resident' | 'task' | 'hand';
export type OrganIsolation = 'none' | 'worktree' | 'pod';
/** Who the organ serves (DESIGN-DEBUG-ORGAN-SPLIT · 대표 12-12 ②): `product` = ships to users (market · 1-machine profile) · `hq` = the
 *  HQ's own development/immune body, never shipped. Absent = not declared (no audience lint). */
export type OrganAudience = 'product' | 'hq';
const AUDIENCES: readonly OrganAudience[] = ['product', 'hq'];
const ISOLATIONS: readonly OrganIsolation[] = ['none', 'worktree', 'pod'];

export interface OrganMember {
  readonly role: string;
  readonly kind: OrganMemberKind;
  /** resident: graphs/loop-agents/<agent>/agent.yaml */
  readonly agent?: string;
  /** task: graphs/loop-agents/_templates/<template>/agent.yaml */
  readonly template?: string;
  /** task: the isolation the work needs (none · worktree · pod) — NOT a body kind (대표 12-04 «이종 몸이 한 기관에»): the one
   *  assignment door picks the body (subagent · child harness · Pod · hand tab · resident) that gives this isolation. */
  readonly isolation?: OrganIsolation;
  /** task: at most this many task Elans (slots) at once. */
  readonly max?: number;
  /** hand: hands one slot borrows. */
  readonly perSlot?: number;
  /** task: the brain the Elan of this role thinks with (ELAN-ORGAN-LIVE-STARTELAN) — a uses.yaml loop-voice grade (brain-high ·
   *  brain-base · apex …) or an LLM route id (claude-acp …). Absent = the template's own `brain:` · else the door's family order. */
  readonly brain?: string;
  /** Task roles whose units must finish before this role starts. */
  readonly after?: readonly string[];
  /** Display name / color of the role on the swarm view (organ-event@1 organ.formed depts · optional · text only). */
  readonly label?: string;
  readonly color?: string;
  readonly duty: string;
  /** ORGAN-MEMBERS-FROM-LIAISON: generated from liaison-map `up:` (members_from) — the membership is the liaison row, not this file. */
  readonly fromLiaison?: true;
  /** ORGAN-MEMBERS-FROM-LIAISON: a helper used as a door (`borrow:` · MK/UX borrow DSP · RUN-DOCTOR) — not a member of this organ. */
  readonly borrowed?: true;
}

export interface OrganKpiSpec { readonly name: string; readonly dir: 'at_most' | 'at_least'; readonly target: number }

export interface OrganSpec {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly level: OrganLevel;
  /** product (ships to users) · hq (HQ-only body) — see OrganAudience · absent = undeclared. */
  readonly audience?: OrganAudience;
  /** A contested hand goes to the lower number first. */
  readonly priority: number;
  readonly members: readonly OrganMember[];
  readonly form: { readonly source: string; readonly unitsAtLeast: number; readonly windowMin: number; readonly repairProgressMin?: number; readonly bodyShiftMax?: number; readonly agedFailMin?: number;
    /** TC-ELAN-ACT-ZERO: the front-red row's due (min) · absent = the wait target (or window) as before */
    readonly rxDueMin?: number;
    /** TC-ELAN-ACT-ZERO: the addresses a missed front-red row climbs through before the policy tail (OP · DIRECTOR) · absent = the organ's own address */
    readonly rxLadder?: readonly string[] };
  readonly dissolve: { readonly whenAllDone: boolean; readonly onBudgetExhausted: boolean; readonly idleMin: number };
  readonly budget: { readonly elanRunsMax: number; readonly wallMin: number };
  /** A resident member whose last tick is older than this is down. */
  readonly membersFreshMin: number;
  readonly contract: { readonly kpis: readonly OrganKpiSpec[]; readonly organs: Readonly<Record<string, readonly string[]>> };
  /** Captain election (대표 12-04 00:4x «캡틴 엘란을 선정»): the first role in `order` with an up member · within the task role the
   *  slot with the most brain headroom. The captain owns the organ's KPI and decisions; captain down → re-elect. */
  readonly captain: { readonly order: readonly string[] };
  /** The TA verbs every task Elan of this organ runs, in order (대표 «TA 7동사») — named only; the verb catalog gives the call. */
  readonly verbs: readonly OrganVerb[];
  /** The organ's own signal channel, opened at formation and closed at dissolution (subscribers = member roles). */
  readonly signals: { readonly topics: readonly string[]; readonly subscribers: readonly string[] };
  /** Who supervises the organ's work graph (대표 12-03 21:11 «외부 감독도 지정 가능 · 런닥터·부검 등 ARG»): `captain` (internal ·
   *  the default) or an external resident Elan by id (e.g. run-doctor). Down → the captain takes over (recorded). `arg` bounds
   *  what the supervisor may change in a run: edits per run · node kinds it may insert · graph `supervisors:` authority. */
  /** aggregate@1 over artifact envelopes (ELAN-ORGAN-AGGREGATE-CHECK · organ.yaml `package:`): the captain's package schema ⊕
   *  declared consistency checks ⊕ the conflict decision — absent = none. */
  readonly package?: AggregateSpec | null;
  /** The owner's sign-off node (ELAN-ORGAN-HUMAN-DECISION · organ.yaml `sign_off:`): the checked package goes to the owner as one
   *  real decision card before delivery — approve · rework-<role> · stop. `wait_min` bounds the wait (also the ask-owner wait). */
  readonly signOff?: { readonly waitMin: number } | null;
  readonly supervisor: { readonly ref: string; readonly arg: { readonly maxEdits: number; readonly allowedKinds: readonly string[]; readonly authority: readonly string[] } };
  /** The captain's aggregation step (대표 12-03 23:41 «독립 부분마다 엘란 하나 + 지휘·취합하는 캡틴 — 산출 병합 · 일관성 교차 확인 ·
   *  충돌 해소»): the captain graph calls `call` (aggregate@1) over every part's output — `merge` = the fields united, `checks` =
   *  the consistency checks (closed vocabulary · kit/elan-organ/aggregate.ts) with the exit each failure takes, `resolve` = what the
   *  captain does on a conflict (serialize = re-run the conflicting parts one after another) at most `maxRounds` times. */
  readonly aggregate?: OrganAggregateSpec;
  /** ORGAN-MEMBERS-FROM-LIAISON: `members_from.liaison` — the owner · the generated agents · slot roles no child fills (dropped from
   *  captain.order / subscribers) · where the children came from (liaison · last good snapshot · none). */
  readonly liaison?: { readonly owner: string; readonly generated: readonly string[]; readonly unfilled: readonly string[]; readonly source: LiaisonSourceKind };
}
export interface OrganAggregateSpec {
  readonly call: string;
  readonly merge: readonly string[];
  readonly checks: readonly { readonly check: string; readonly onFail: 'conflict' | 'needs-human' }[];
  readonly resolve: { readonly conflict: 'serialize' | 'needs-human'; readonly maxRounds: number };
}

/** One TA verb (collect · research · decide · make · execute · verify · remember) as the organ runs it. */
export interface OrganVerb {
  /** A verb name or alias of the verb catalog (graphs/units/verbs/verbs.yaml · e.g. «collect» = watch). */
  readonly verb: string;
  /** A variant call the organ asks for (e.g. `make-code@1`) — null = the verb's main unit. */
  readonly variant: string | null;
  /** The unit call the catalog resolved (filled by the loader · null = not in the catalog). */
  readonly call: string | null;
}

/** How a task Elan of the organ calls a verb (대표 12-04 01:0x «하니스의 완전 그래프화가 먼저»): organs run on GRAPH verbs — every
 *  verb is called through the verb catalog (src/graph-runner/verb-catalog.ts · graphs/units/verbs/verbs.yaml · HARNESS-TO-GRAPH-
 *  COMPLETE slice 1) as a `kind: subgraph · call:` unit. The organ never calls harness code directly; a verb the catalog does not
 *  know is a missing organ, never a silent inline step. */
export const verbVia = (v: OrganVerb): string => (v.call ? `subgraph ${v.call}` : `no catalog entry for «${v.verb}» (graphs/units/verbs/verbs.yaml)`);

/** Fill each verb's call from the catalog (pure: the catalog is an argument). */
export function withVerbCalls(spec: OrganSpec, catalog: VerbCatalog | null): OrganSpec {
  return { ...spec, verbs: spec.verbs.map(v => {
    const e = catalog ? resolveVerb(catalog, v.verb) : null;
    const call = !e ? null : v.variant ? ([e.call, ...e.variants.map(x => x.call)].includes(v.variant) ? v.variant : null) : e.call;
    return { ...v, call };
  }) };
}

const LEVELS: readonly OrganLevel[] = ['shadow', 'live', 'off'];
const KINDS: readonly OrganMemberKind[] = ['resident', 'task', 'hand'];

/** The convener (kind resident · role convener) and the task role every organ needs. */
export const convenerOf = (s: OrganSpec): OrganMember => s.members.find(m => m.role === 'convener')!;
export const taskRoleOf = (s: OrganSpec): OrganMember => s.members.find(m => m.kind === 'task')!;
/** Every task member (one per department lane) — the first is the default for a unit without a role. */
export const taskRolesOf = (s: OrganSpec): OrganMember[] => s.members.filter(m => m.kind === 'task');
/** The task member a unit / slot role names (unknown or absent role = the first task member). */
export const taskMemberFor = (s: OrganSpec, role: string | null | undefined): OrganMember => taskRolesOf(s).find(m => m.role === role) ?? taskRoleOf(s);
export const doctorOf = (s: OrganSpec): OrganMember | undefined => s.members.find(m => m.role === 'doctor' && m.kind === 'resident');
export const handRoleOf = (s: OrganSpec): OrganMember | undefined => s.members.find(m => m.kind === 'hand');
export const memberRef = (m: OrganMember): string => (m.kind === 'resident' ? `resident:${m.agent}` : m.kind === 'task' ? `task:${m.template}` : `hand:${m.role}`);

/** Parse one organ.yaml. Pure (text in) — errors name the field. */
export function parseOrganSpec(text: string, liaison?: LiaisonSource): { spec: OrganSpec | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown>;
  try { doc = (parseYaml(text) ?? {}) as Record<string, unknown>; } catch (e) { return { spec: null, errors: [`yaml: ${(e as Error).message.split('\n')[0]}`] }; }
  if (doc.apiVersion !== ORGAN_API) errors.push(`apiVersion must be ${ORGAN_API}`);
  const policies = (doc.policies && typeof doc.policies === 'object' ? doc.policies : {}) as Record<string, unknown>;
  const num = (v: unknown, at: string): number => {
    if (typeof v === 'string' && v.startsWith('$policies.')) {
      const key = v.slice('$policies.'.length); const p = policies[key];
      if (typeof p === 'number' && Number.isFinite(p) && p >= 0) return p;
      errors.push(`${at}: ${v} is not a non-negative number in policies`); return Number.NaN;
    }
    errors.push(`${at}: must be a $policies ref (numbers live in policies:)`); return Number.NaN;
  };
  const str = (v: unknown, at: string): string => { if (typeof v === 'string' && v.trim()) return v.trim(); errors.push(`${at}: required text`); return ''; };
  const obj = (v: unknown, at: string): Record<string, unknown> => { if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; errors.push(`${at}: required map`); return {}; };
  const bool = (v: unknown, at: string): boolean => { if (typeof v === 'boolean') return v; errors.push(`${at}: true or false`); return false; };

  const id = str(doc.id, 'id');
  if (id && !/^[a-z][a-z0-9-]*$/u.test(id)) errors.push('id: lower-case letters, digits, dashes');
  const level = doc.level as OrganLevel;
  if (!LEVELS.includes(level)) errors.push(`level: one of ${LEVELS.join(' · ')}`);
  if (id === 'dev-mission' && level === 'shadow') errors.push('level: dev-mission requires live or off');
  const audience = doc.audience as OrganAudience | undefined;
  if (audience !== undefined && !AUDIENCES.includes(audience)) errors.push(`audience: one of ${AUDIENCES.join(' · ')}`);
  const members: OrganMember[] = [];
  if (!Array.isArray(doc.members) || !doc.members.length) errors.push('members: required list');
  for (const [i, raw] of (Array.isArray(doc.members) ? doc.members : []).entries()) {
    const m = obj(raw, `members[${i}]`); const at = `members[${i}]`;
    const kind = m.kind as OrganMemberKind;
    if (!KINDS.includes(kind)) { errors.push(`${at}.kind: one of ${KINDS.join(' · ')}`); continue; }
    const base = { role: str(m.role, `${at}.role`), kind, duty: str(m.duty, `${at}.duty`),
      ...(typeof m.label === 'string' && m.label.trim() ? { label: m.label.trim() } : {}), ...(typeof m.color === 'string' && /^#[0-9a-f]{6}$/iu.test(m.color) ? { color: m.color } : {}) };
    if (kind === 'resident') members.push({ ...base, agent: str(m.agent, `${at}.agent`) });
    else if (kind === 'task') {
      if (!ISOLATIONS.includes(m.isolation as OrganIsolation)) errors.push(`${at}.isolation: one of ${ISOLATIONS.join(' · ')} (the body is the assignment door's pick, never named here)`);
      if (m.brain !== undefined && (typeof m.brain !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(m.brain))) errors.push(`${at}.brain: a loop-voice grade or an LLM route id`);
      const after = Array.isArray(m.after) && m.after.every(r => typeof r === 'string') ? m.after as string[] : undefined;
      if (m.after !== undefined && !after) errors.push(`${at}.after: expected task role names`);
      members.push({ ...base, ...(after ? { after } : {}), template: str(m.template, `${at}.template`), isolation: m.isolation as OrganIsolation, max: num(m.max, `${at}.max`),
        ...(typeof m.brain === 'string' ? { brain: m.brain } : {}) });
    }
    else members.push({ ...base, perSlot: num(m.per_slot, `${at}.per_slot`) });
  }
  // ORGAN-MEMBERS-FROM-LIAISON: `borrow:` — helpers used as doors (resident · borrowed) · `members_from:` — the generated members
  for (const [i, raw] of (Array.isArray(doc.borrow) ? doc.borrow : doc.borrow === undefined ? [] : (errors.push('borrow: list'), [])).entries()) {
    const m = obj(raw, `borrow[${i}]`);
    members.push({ role: str(m.role, `borrow[${i}].role`), kind: 'resident', agent: str(m.agent, `borrow[${i}].agent`), duty: str(m.duty, `borrow[${i}].duty`), borrowed: true,
      ...(typeof m.label === 'string' && m.label.trim() ? { label: m.label.trim() } : {}) });
  }
  let liaisonInfo: OrganSpec['liaison'];
  if (doc.members_from !== undefined) {
    const mf = obj(doc.members_from, 'members_from');
    const owner = str(mf.liaison, 'members_from.liaison').toUpperCase();
    const slots = new Map<string, { role: string; label?: string; duty?: string }>();
    for (const [role, raw] of Object.entries(mf.slots === undefined ? {} : obj(mf.slots, 'members_from.slots'))) {
      const sl = typeof raw === 'string' ? { agent: raw } : obj(raw, `members_from.slots.${role}`);
      const agent = str(sl.agent, `members_from.slots.${role}.agent`);
      if (slots.has(agent)) errors.push(`members_from.slots: ${agent} fills two slots`);
      slots.set(agent, { role, ...(typeof sl.label === 'string' ? { label: sl.label } : {}), ...(typeof sl.duty === 'string' ? { duty: sl.duty } : {}) });
    }
    const src = (liaison ?? repoLiaisonSource(REPO, defaultSnapshotDir())).childrenOf(owner);
    const generated: string[] = [];
    for (const c of src.children) {
      if (members.some(m => m.agent === c.agent && !m.borrowed)) continue; // the convener (or an explicit member) is already there
      const slot = slots.get(c.agent);
      members.push({ role: slot?.role ?? c.agent, kind: 'resident', agent: c.agent, duty: slot?.duty ?? c.duty, label: slot?.label ?? c.address, fromLiaison: true });
      generated.push(c.agent);
    }
    const unfilled = [...slots.entries()].filter(([agent]) => !generated.includes(agent)).map(([, v]) => v.role);
    liaisonInfo = { owner, generated, unfilled, source: src.source };
  }
  if (!members.some(m => m.role === 'convener' && m.kind === 'resident')) errors.push('members: one resident member with role convener');
  // one task member per department lane (ELAN-ORGAN-LIVE-STARTELAN · a unit's `role` picks its member · no role = the first)
  if (members.filter(m => m.kind === 'task').length < 1) errors.push('members: at least one task member (the Elan template the work splits over)');
  const tasks = members.filter(m => m.kind === 'task');
  const predecessors = new Set<string>();
  for (const task of tasks) {
    for (const role of task.after ?? []) {
      if (!predecessors.has(role)) errors.push(`members: ${task.role}.after must reference an earlier task role (${role})`);
    }
    predecessors.add(task.role);
  }
  const roles = members.map(m => m.role);
  if (new Set(roles).size !== roles.length) errors.push('members: role names are unique');
  const form = obj(doc.form, 'form'); const dis = obj(doc.dissolve, 'dissolve'); const bud = obj(doc.budget, 'budget');
  const con = obj(doc.contract, 'contract');
  const kpis: OrganKpiSpec[] = [];
  for (const [i, raw] of (Array.isArray(con.kpis) ? con.kpis : []).entries()) {
    const k = obj(raw, `contract.kpis[${i}]`);
    const dir = 'at_most' in k ? 'at_most' : 'at_least' in k ? 'at_least' : null;
    if (!dir) { errors.push(`contract.kpis[${i}]: at_most or at_least`); continue; }
    kpis.push({ name: str(k.name, `contract.kpis[${i}].name`), dir, target: num(k[dir], `contract.kpis[${i}].${dir}`) });
  }
  const organs: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(obj(con.organs, 'contract.organs'))) {
    if (!Array.isArray(v) || v.some(x => typeof x !== 'string')) { errors.push(`contract.organs.${k}: list of move names`); continue; }
    if (!kpis.some(x => x.name === k)) errors.push(`contract.organs.${k}: no such KPI in contract.kpis`);
    organs[k] = v as string[];
  }
  const cap = obj(doc.captain, 'captain');
  // an unfilled liaison slot (its agent climbs elsewhere now) drops out of the captain order and the subscribers — never an error
  const filled = (r: string): boolean => !liaisonInfo?.unfilled.includes(r);
  const order = Array.isArray(cap.order) ? cap.order.filter((x): x is string => typeof x === 'string').filter(filled) : [];
  if (!order.length) errors.push('captain.order: list of member roles');
  for (const r of order) if (!members.some(m => m.role === r)) errors.push(`captain.order: no member role ${r}`);
  if (order.some(r => members.find(m => m.role === r)?.kind === 'hand')) errors.push('captain.order: a hand is not an Elan (no captain)');
  const verbs: OrganVerb[] = [];
  for (const [i, raw] of (Array.isArray(doc.verbs) ? doc.verbs : []).entries()) {
    const v = obj(raw, `verbs[${i}]`);
    const verb = str(v.verb, `verbs[${i}].verb`);
    if (verb && !/^[a-z][a-z0-9-]*$/u.test(verb)) errors.push(`verbs[${i}].verb: a verb name of the verb catalog`);
    const variant = typeof v.variant === 'string' && v.variant.trim() ? v.variant.trim() : null;
    verbs.push({ verb, variant, call: null });
  }
  if (!verbs.length) errors.push('verbs: required list (the TA verbs the task Elans run)');
  const sig = obj(doc.signals, 'signals');
  const topics = Array.isArray(sig.topics) ? sig.topics.filter((x): x is string => typeof x === 'string') : [];
  const subscribers = Array.isArray(sig.subscribers) ? sig.subscribers.filter((x): x is string => typeof x === 'string').filter(filled) : [];
  if (!topics.length) errors.push('signals.topics: required list');
  for (const r of subscribers) if (!members.some(m => m.role === r)) errors.push(`signals.subscribers: no member role ${r}`);
  const supRaw = doc.supervisor === undefined ? {} : obj(doc.supervisor, 'supervisor');
  const supRef = supRaw.ref === undefined ? 'captain' : str(supRaw.ref, 'supervisor.ref');
  if (supRef !== 'captain' && !members.some(m => m.kind === 'resident' && m.agent === supRef) && !/^[a-z][a-z0-9-]*$/u.test(supRef)) errors.push('supervisor.ref: captain or a resident Elan id');
  const argRaw = obj(supRaw.arg, 'supervisor.arg');
  const list = (v: unknown, at: string): string[] => { if (Array.isArray(v) && v.length && v.every(x => typeof x === 'string')) return v as string[]; errors.push(`${at}: non-empty list`); return []; };
  const supervisor = { ref: supRef, arg: { maxEdits: num(argRaw.max_edits, 'supervisor.arg.max_edits'), allowedKinds: list(argRaw.allowed_kinds, 'supervisor.arg.allowed_kinds'), authority: list(argRaw.authority, 'supervisor.arg.authority') } };
  const spec: OrganSpec = {
    id, title: str(doc.title, 'title'), goal: str(doc.goal, 'goal'), level, ...(audience ? { audience } : {}), priority: num(doc.priority, 'priority'), members,
    form: { source: str(form.source, 'form.source'), unitsAtLeast: num(form.units_at_least, 'form.units_at_least'), windowMin: num(form.window_min, 'form.window_min'),
      ...(form.repair_progress_min === undefined ? {} : { repairProgressMin: num(form.repair_progress_min, 'form.repair_progress_min') }),
      bodyShiftMax: form.body_shift_max === undefined ? 1 : Math.max(0, Math.floor(num(form.body_shift_max, 'form.body_shift_max'))),
      ...(form.aged_fail_min === undefined ? {} : { agedFailMin: num(form.aged_fail_min, 'form.aged_fail_min') }),
      ...(form.rx_due_min === undefined ? {} : { rxDueMin: num(form.rx_due_min, 'form.rx_due_min') }),
      ...(form.rx_ladder === undefined ? {} : { rxLadder: list(form.rx_ladder, 'form.rx_ladder').map(a => a.toUpperCase()) }),
    },
    dissolve: { whenAllDone: bool(dis.when_all_done, 'dissolve.when_all_done'), onBudgetExhausted: bool(dis.on_budget_exhausted, 'dissolve.on_budget_exhausted'), idleMin: num(dis.idle_min, 'dissolve.idle_min') },
    budget: { elanRunsMax: num(bud.elan_runs_max, 'budget.elan_runs_max'), wallMin: num(bud.wall_min, 'budget.wall_min') },
    membersFreshMin: num(doc.members_fresh_min, 'members_fresh_min'),
    contract: { kpis, organs },
    captain: { order }, verbs, signals: { topics, subscribers }, supervisor,
    ...(doc.aggregate === undefined ? {} : { aggregate: parseAggregate(obj(doc.aggregate, 'aggregate'), num, errors) }),
    ...(liaisonInfo ? { liaison: liaisonInfo } : {}),
  };
  // aggregate@1 over artifact envelopes (ELAN-ORGAN-AGGREGATE-CHECK · aggregate-package.ts) — its own key; `aggregate:` above is the
  // dev-mission captain's file/unit checks (#42334 · aggregate.ts)
  if (doc.package !== undefined) {
    const a = parseAggregateSpec(doc.package, policies);
    errors.push(...a.errors.map(e => e.replace(/^aggregate\./u, 'package.')));
    for (const p of a.spec?.package.parts ?? []) if (!members.some(m => m.kind === 'task' && m.role === p.role)) errors.push(`package.package.parts: ${p.role} is not a task member role`);
    (spec as { package: AggregateSpec | null }).package = a.spec;
  }
  if (doc.sign_off !== undefined) {
    const so = obj(doc.sign_off, 'sign_off');
    if (doc.package === undefined) errors.push('sign_off: needs package: (the owner signs off the checked package)');
    (spec as { signOff: { waitMin: number } | null }).signOff = { waitMin: num(so.wait_min, 'sign_off.wait_min') };
  }
  return errors.length ? { spec: null, errors } : { spec, errors };
}

const AGG_FAIL = ['conflict', 'needs-human'] as const;
const AGG_RESOLVE = ['serialize', 'needs-human'] as const;
function parseAggregate(a: Record<string, unknown>, num: (v: unknown, at: string) => number, errors: string[]): OrganAggregateSpec {
  const call = typeof a.call === 'string' && /^[a-z][a-z0-9-]*@\d+$/u.test(a.call) ? a.call : (errors.push('aggregate.call: a unit call (aggregate@1)'), '');
  const merge = Array.isArray(a.merge) && a.merge.length && a.merge.every(x => typeof x === 'string') ? a.merge as string[] : (errors.push('aggregate.merge: non-empty list of fields'), []);
  const checks = (Array.isArray(a.checks) ? a.checks : []).flatMap((c, i) => {
    const r = c as { check?: unknown; on_fail?: unknown };
    if (typeof r?.check !== 'string' || !AGG_FAIL.includes(r.on_fail as never)) { errors.push(`aggregate.checks[${i}]: { check, on_fail: ${AGG_FAIL.join('|')} }`); return []; }
    return [{ check: r.check, onFail: r.on_fail as 'conflict' | 'needs-human' }];
  });
  if (!checks.length) errors.push('aggregate.checks: at least one consistency check');
  const res = (a.resolve && typeof a.resolve === 'object' ? a.resolve : {}) as { conflict?: unknown; max_rounds?: unknown };
  if (!AGG_RESOLVE.includes(res.conflict as never)) errors.push(`aggregate.resolve.conflict: one of ${AGG_RESOLVE.join(' · ')}`);
  return { call, merge, checks, resolve: { conflict: (res.conflict as 'serialize' | 'needs-human') ?? 'needs-human', maxRounds: num(res.max_rounds, 'aggregate.resolve.max_rounds') } };
}

// ── loader ─────────────────────────────────────────────────────────────────────────────────────────────────────

const REPO = resolve(import.meta.dir, '..', '..', '..');
export const organsDir = (repo = REPO): string => join(repo, 'graphs', 'loop-agents', '_organs');

export interface MemberResolution { readonly ref: string; readonly role: string; readonly resolved: boolean; readonly where: string }
export interface VerbResolution { readonly verb: string; readonly call: string | null; readonly resolved: boolean }
export interface LoadedOrgan {
  readonly dir: string;
  readonly name: string;
  readonly spec: OrganSpec | null;
  readonly errors: readonly string[];
  readonly members: readonly MemberResolution[];
  readonly verbs: readonly VerbResolution[];
  /** Where it came from: `repo` (graphs/loop-agents/_organs) or `plugin:<id>` (an installed organ pack · ELAN-ORGAN-PLUGIN-PACK). */
  readonly source: string;
  /** The template roots its task members resolve against (the repo's _templates · then the pack's own). */
  readonly templateRoots: readonly string[];
}

/** A verb resolves when the verb catalog names it (and the variant, when one is asked). */
export const resolveVerbs = (spec: OrganSpec): VerbResolution[] => spec.verbs.map(v => ({ verb: v.verb, call: v.call, resolved: v.call !== null }));

/** Every member points at something that exists in this checkout: a resident agent.yaml · a task template agent.yaml. Hands are
 *  borrowed from the worker census at run time (resolved = true · where = census). */
export function resolveMembers(spec: OrganSpec, repo = REPO, packTemplates: readonly string[] = []): MemberResolution[] {
  return spec.members.map(m => {
    const where = m.kind === 'resident' ? join('graphs', 'loop-agents', m.agent!, 'agent.yaml')
      : m.kind === 'task' ? join('graphs', 'loop-agents', '_templates', m.template!, 'agent.yaml') : 'worker census (eln work workers)';
    // a task template may ship in the organ's own pack (ELAN-ORGAN-PLUGIN-PACK) — the repo's copy first
    const inPack = m.kind === 'task' ? packTemplates.map(r => join(r, m.template!, 'agent.yaml')).find(f => existsSync(f)) ?? null : null;
    return { ref: memberRef(m), role: m.role, resolved: m.kind === 'hand' || existsSync(join(repo, where)) || !!inPack, where: inPack && !existsSync(join(repo, where)) ? inPack : where };
  });
}

let organsCache: { organs: LoadedOrgan[]; at: number } | null = null;
/** All declared organs (one dir per organ · organ.yaml). A refused file is returned with its errors, never dropped. */
export function loadOrgans(repo?: string, catalog?: VerbCatalog | null,
  packs?: readonly InstalledOrganPack[], liaison?: LiaisonSource): LoadedOrgan[] {
  const isDefault = repo === undefined && catalog === undefined && packs === undefined && liaison === undefined
    && !process.env.ELANOUS_LIAISON_SNAPSHOT_DIR?.trim();
  const nowMs = Date.now();
  if (isDefault && organsCache && nowMs - organsCache.at < 60_000) return organsCache.organs;
  const r = repo ?? REPO;
  const cat = catalog === undefined ? shippedVerbCatalog().catalog : catalog;
  const pks = packs ?? installedOrganPacks();
  const lia = liaison ?? repoLiaisonSource(r, defaultSnapshotDir());
  const repoTemplates = join(r, 'graphs', 'loop-agents', '_templates');
  const one = (root: string, name: string, source: string, packTemplates: readonly string[]): LoadedOrgan[] => {
    const file = join(root, name, 'organ.yaml');
    if (!existsSync(file)) return [];
    const { spec, errors } = parseOrganSpec(readFileSync(file, 'utf8'), lia);
    const errs = spec && spec.id !== name ? [`id ${spec.id} ≠ directory ${name}`] : errors;
    if (spec?.level === 'shadow') errs.push('level: shadow is unsupported for installed organs; use live or off');
    const ok = spec && !errs.length ? withVerbCalls(spec, cat) : null;
    return [{ dir: join(root, name), name, spec: ok, errors: errs, members: ok ? resolveMembers(ok, r, packTemplates) : [], verbs: ok ? resolveVerbs(ok) : [],
      source, templateRoots: [repoTemplates, ...packTemplates] }];
  };
  const root = organsDir(r);
  const shipped = existsSync(root)
    ? readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort().flatMap(name => one(root, name, 'repo', []))
    : [];
  // ELAN-ORGAN-PLUGIN-PACK: then every installed organ pack — the repo wins an id clash (the pack copy is reported, never merged)
  const seen = new Set(shipped.map(o => o.name));
  const fromPacks = pks.flatMap(p => p.organs.flatMap(o => {
    if (seen.has(o.id)) return [{ dir: join(packOrgansDir(p.pkg), o.id), name: o.id, spec: null, errors: [`shadowed: the repo ships organ ${o.id} — plugin:${p.plugin} is not loaded`], members: [], verbs: [], source: `plugin:${p.plugin}`, templateRoots: [] }];
    seen.add(o.id);
    return one(packOrgansDir(p.pkg), o.id, `plugin:${p.plugin}`, [packTemplatesDir(p.pkg)]);
  }));
  const out = audienceRoleClashes([...shipped, ...fromPacks]);
  if (isDefault) organsCache = { organs: out, at: nowMs };
  return out;
}

/** DESIGN-DEBUG-ORGAN-SPLIT (대표 12-12 ② «사용자 기관에 본부 개발 도구를 싣지 않는다»): a task role an `audience: hq` organ declares
 *  must not also be a task role of an `audience: product` organ — the product organ is refused (spec null · error names the HQ
 *  organ), never silently merged. Organs without an audience are not compared. */
export function audienceRoleClashes(organs: readonly LoadedOrgan[]): LoadedOrgan[] {
  const hqRoles = new Map<string, string>();
  for (const o of organs) if (o.spec?.audience === 'hq') for (const m of taskRolesOf(o.spec)) if (!hqRoles.has(m.role)) hqRoles.set(m.role, o.name);
  return organs.map(o => {
    if (o.spec?.audience !== 'product') return o;
    const clash = taskRolesOf(o.spec).filter(m => hqRoles.has(m.role));
    if (!clash.length) return o;
    const errors = clash.map(m => `members: task role ${m.role} belongs to the HQ organ ${hqRoles.get(m.role)} (audience hq) — a product organ does not carry it`);
    return { ...o, spec: null, errors: [...o.errors, ...errors], members: [], verbs: [] };
  });
}
