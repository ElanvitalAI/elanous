import type { AgentCard } from './card.js';
import type { AgentLevel, AgentMemory, AgentState, Recall } from './memory.js';
import type { ShellPlan } from './v3/smart.js';
import type { Readback } from '../kit/incident/index.js';
import type { OutcomePorts } from '../kit/outcome-check/index.js';
import type { ElanMemoryWriteHookResult, NonCompliantElanReport } from '../kit/elan-memory/index.js';

export interface Subject { readonly id: string; readonly kind: string; readonly summary: string; readonly ageMin?: number }
export interface CardCounts { readonly due_cards: number; readonly rejected_cards: number }
export interface Observation {
  readonly cardCounts?: CardCounts;
  /** Elapsed milliseconds per body phase, including actions completed after observe. */
  readonly phaseMs?: Readonly<Record<string, number>>;
  /** The observation has budget-deferred work. Its KPI is provisional. */
  readonly partial?: true;
  /** Questions of the observation that were late, and what was used instead. */
  readonly late?: readonly string[];
  /** The KPI value now (null = unknown — never read as 0). */
  readonly kpi: number | null;
  /** A measured violation independent of the numeric queue depth. */
  readonly kpiBreach?: string;
  readonly subjects: readonly Subject[];
  readonly facts: readonly string[];
  /** SUPPLY-KPI-PICKABLE-PER-IDLE: what the KPI value is made of (numerator · denominator · an UNMEASURED reason) — it rides the
   *  breach row and the L0 card next to the KPI line · absent = the KPI line alone */
  readonly kpiDetail?: string;
  /** One observation line appended to the tick KPI summary. */
  readonly summary?: string;
  /** Outcome patterns seen this tick (e.g. `tsc-timeout@msb1`) — 3× in a week → candidate lesson. */
  readonly patterns?: readonly { readonly key: string; readonly lesson: string }[];
  /** Faults the body names this tick → kit/incident raise by the shell (key = the fault · owner = one seat). */
  readonly incidents?: readonly { readonly key: string; readonly owner: string; readonly detail: string; readonly severity?: string; readonly refs?: readonly string[] }[];
  /** ELAN-V2: closed incidents verified this tick so `kit:elan-memory.after-outcome` records reusable lessons. */
  readonly closedIncidents?: readonly { readonly key: string; readonly action: string; readonly target: string; readonly note?: string }[];
  /** LOOP-READ-INCIDENT: the subject's source threw / could not be read this tick — the exception line (message ⊕ `src/…:line`).
   *  Set = this tick is unreadable whatever else was seen (the shell raises the read-failure incident with this text). */
  readonly unreadable?: string;
}
export interface PlannedAction { readonly action: string; readonly target: string; readonly why: string }
export interface ActionResult {
  readonly ok: boolean; readonly line: string; readonly ref?: string; readonly undo?: string; readonly before?: string; readonly after?: string;
  readonly expectedImprovement?: string;
  /** LOOP-AGENT-V4: deferred inside the tick due to decision/thread budget — recorded without advancing failStreak or acted. */
  readonly deferred?: boolean;
  /** LOOP-AGENT-V3-CLOSED-LOOP: the receipt this action expects (assign → claimed · wake → turn opened · request → reply/ack).
   *  Registered in kit/incident when the runtime has the `incidents` port; the body's `readback` probe answers it on later ticks. */
  readonly readback?: { readonly action: string; readonly target?: string; readonly ref?: string; readonly deadlineMin?: number; readonly owner?: string; readonly severity?: string };
}
export interface BodyCtx { readonly now: Date; readonly card: AgentCard; readonly state: AgentState; readonly recall: Recall | null; readonly level: AgentLevel;
  /** One question of the observation (kit/tick-clock/ask): a late one is answered by its last value and its time. Absent = a body run on its own. */
  readonly ask?: import('../kit/tick-clock/ask.js').Ask }
export interface ActionDef {
  readonly describe: string;
  /** Optional policy-backed cooldown for this target; absent uses the card's default. */
  cooldownMin?(target: string, ctx: BodyCtx): number | undefined;
  run(target: string, ctx: BodyCtx & { readonly obs: Observation; readonly by: string }): Promise<ActionResult> | ActionResult;
}
/** The L1 body: deterministic, LLM 0. */
export interface AgentBody {
  observe(ctx: BodyCtx): Promise<Observation> | Observation;
  plan(obs: Observation, ctx: BodyCtx): readonly PlannedAction[];
  readonly actions: Readonly<Record<string, ActionDef>>;
  /** Whether planning may substitute a learned fallback on this target. */
  canSubstitute?(action: string, target: string, ctx: BodyCtx): boolean;
  /** Owner handoff when every candidate was excluded by the body. */
  planHandoff?(ctx: BodyCtx): { readonly key: string; readonly detail: string } | null;
  /** Actions whose planner and executor enforce a separate slot budget. Card rights still apply. */
  readonly slotLimitedActions?: ReadonlySet<string>;
  /** Observe actual tick outcomes after the rights gate, including shadow and deferred actions. */
  onTickEnd?(ctx: BodyCtx, acted: readonly string[]): void | Promise<void>;
  /** A policy exclusion keeps a historical readback out of this tick without changing its ledger state. */
  skipReadback?(rb: Readback): boolean;
  /** LOOP-AGENT-V3-CLOSED-LOOP: did the receipt an earlier action expected arrive? true = met · false = not yet · null = unknown. */
  readback?(rb: import('../kit/incident/index.js').Readback, ctx: BodyCtx & { readonly obs: Observation }): boolean | null;
  /** BRD-LOOP-AGENT (대표 12-01 «실행에 제약이 없도록»): a declared rights table (kit/agent-rights) the voice may pick from — its
   *  prompt lines ⊕ its runner (null = not a table command · denied = a deny-list row, already carded to the L0 by the body). */
  readonly rights?: { readonly text: string; run(cmd: Record<string, unknown>, from: string): Promise<{ readonly status: 'done' | 'refused' | 'denied'; readonly line: string; readonly refs: readonly string[] } | null> };
}

/** `opts.exclude` (DSP-VOICE-REFUSAL-LOOP): `provider/model` ids not to ask this turn — the one retry after a refusal. */
export interface VoiceLlm { complete(system: string, user: string, opts?: { readonly exclude?: readonly string[] }): Promise<{ text: string; model: string; trail?: readonly string[]; runtime?: string }> }
export interface AgentPorts {
  readonly verbWatchRoot?: string;
  readonly memory: AgentMemory;
  writeFrozen?(): boolean;
  /** Durable mail, deduped by key (null = already sent). */
  post(key: string, to: string, body: string, kind?: string): number | string | null;
  beat(b: { name: string; saw: number; everyMin: number; err?: string; last?: string }): void;
  /** One line into the agent's own channel (proactive voice) — not mail to OP. */
  speak?(line: string): void;
  readonly llm?: VoiceLlm | null;
  /** SUPERVISOR-CORRECTION-JOURNAL rollup sink (live: OP 30-min digest ⊕ ws:supervisors) · omitted = no rollup lines. */
  readonly rollup?: import('./journal.js').RollupSink;
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE: the active HOLD over an act's target («<id> (<owner>)») · null = none · absent = no ledger. */
  holdOn?(target: string, now: Date): string | null;
  /** INCIDENT-ONE-OWNER-CLOCK ⊕ CLOSED-LOOP: the shared incident ledger (kit/incident). Absent = no readbacks, no incidents (v2). */
  readonly incidents?: import('../kit/incident/index.js').IncidentIo;
  /** OUTCOME-CHECK-ONE: the generic probe's sources (kit/outcome-check) — every acted action without its own readback gets the
   *  contract of its name (contracts.yaml). Absent with `incidents` present = contract rows are unreadable → «미측정» at the deadline. */
  readonly outcomes?: OutcomePorts;
  /** LOOP-READ-INCIDENT: one context-bus line (op-context-bus · type status · deduped by key). Absent = no bus line. */
  busLine?(line: { readonly space: string; readonly body: string; readonly refs: readonly string[]; readonly key: string }): void;
  /** COORDINATOR-RIGHTS-PROFILE: the shared rights profile's ports (kit/agent-rights/profile · exec · hosts · backup · ledger).
   *  With agent.yaml `rights: { profile: … }` the voice runs any command the profile allows instead of «권한 밖». Absent = closed set. */
  readonly profile?: import('../kit/agent-rights/profile.js').ProfilePorts;
  /** DSP-TO-ELAN: the resident Elan organs' ports (kit/elan-resident · brain LLM · receipts) — with agent.yaml `elan:` the tick
   *  wraps the body in self-check ⊕ brain. Absent (sims · tests) = the body runs as a plain v3 body. */
  elanOrgans?(existence: string): import('../kit/elan-resident/index.js').ElanOrganDeps;
  /** ORGAN-TARGET-FROM-PHASE-LEDGER r1e: the coordinator's flow KPI against its target in force (tick-kpi coordinatorKpi). A missed
   *  flow KPI (ok false) is a breach for the incident ladder even when the body's control KPI held — the same tick keeps the
   *  breach open and cards the L0. ok null (unmeasured) changes nothing. Absent = the control KPI alone. */
  flowKpi?(): { readonly ok: boolean | null; readonly line: string } | undefined;
}

/** DSP-ACT-HOT-PATH — the act step by section (seconds, one decimal · last-tick budget.actSteps): closedLoop (readbacks ⊕
 *  incident clocks) · raiseObserved (the observation's incidents) · plan (body ⊕ v3 shell plan) · actions (every runAction) ·
 *  incidentReads / incidentReadSec (incident-ledger folds this act did — the 12-15 hot path) · slowestAction («key sec»). */
export interface ActSteps {
  closedLoop: number; raiseObserved: number; plan: number; actions: number; incidentReads: number; incidentReadSec: number; slowestAction?: string;
}

export interface TickReport extends Partial<CardCounts> {
  verbWatch?: { ok: true; met: boolean; outcome: string; runId: string; graphId: string } | { ok: false; error: string };
  readonly phaseMs?: Readonly<Record<string, number>>;
  readonly partial?: true;
  /** Questions of the observation that were late, and what was used instead. */
  readonly late?: readonly string[];
  readonly budget?: { readonly phases: Record<string, number>; readonly deferred: readonly string[]; readonly actSteps?: ActSteps };
  readonly id: string; readonly at: string; readonly level: AgentLevel;
  readonly kpi: number | null; readonly kpiOk: boolean | null; readonly kpiLine: string;
  readonly subjects: number; readonly planned: number;
  readonly acted: string[]; readonly refused: string[]; readonly failed: string[];
  /** DETECT-TO-ACTION: planned but waiting (cooldown · parked streak) with the reason — not refused, not acted. */
  readonly deferred?: string[];
  readonly breach: 'new' | 'ongoing' | 'recovered' | null; readonly escalated: boolean;
  readonly candidates: string[]; readonly promoted: string[]; readonly error?: string;
  /** The subject could not be read SUBJECT_LOST_TICKS ticks in a row → ONE read-failure incident opened (owner GUARDIAN · once per outage ⊕ cause). */
  readonly subjectLost?: boolean;
  /** LOOP-AGENT-V3-SMART-2 (agent.yaml hook nodes): the plan with its reasons · lessons/knowhow learned this tick · the retro written. */
  readonly plan?: ShellPlan;
  readonly learned?: { readonly created: string[]; readonly promoted: string[] };
  readonly retro?: string;
  /** LOOP-AGENT-V3-CLOSED-LOOP: this tick's readback walk (met · retried · failed → incident) ⊕ the incident ladder climbs. */
  readonly readback?: { readonly met: number; readonly retried: string[]; readonly failed: string[]; readonly waiting: number; readonly climbed: string[] };
  /** ELAN-V2: outcome of the configured `v2.memory.write_hook` (or non-compliant report when `v2:` is missing). */
  readonly v2MemoryWrite?: ElanMemoryWriteHookResult;
}

export interface V2TickHookOption {
  readonly hasV2Block: boolean;
  readonly writeHook: string | null;
  readonly onNonCompliant?: (report: NonCompliantElanReport) => void;
}
