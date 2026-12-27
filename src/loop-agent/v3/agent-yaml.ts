// LOOP-AGENT v3 YAML — one portable agent.yaml per loop agent (LOOP-AGENT-V3-YAML · 대표 11-27 11:2x «그래프러너 v2 처럼 yaml
// 로 정의 — 정책 로직 모두 포함» · 11:3x «yaml 정의가 가능하게 · 다른 사람에게 이전도 쉽다» · «마켓에서 유통 · 플러그인 형태»).
//
// S: a loop agent today is goal.yaml (half the card) ⊕ numbers in TS (thresholds · windows) ⊕ a trigger yaml elsewhere ⊕
//    bespoke loaders per agent — it cannot be copied to another install, and a policy change is a code change.
// C: the graph runner v2 already proved the shape (trigger predicates · nodes · edges · done-when as data); a loop agent must
//    become the same: one self-contained directory, no host / seat / path / account baked in, its requires checked loudly.
// Q: what is the smallest format that defines an agent fully and compiles to the runtime that exists, behaviour unchanged?
// A: `graphs/loop-agents/<id>/agent.yaml` (apiVersion elanous/loop-agent@3): manifest (plugin package: name · version ·
//    requires {executor · kits · node_kinds · facts} · provides {agent · kpis}) · identity (+ soul/knowhow refs inside the
//    dir) · supervisor by org DUTY · policies (the only numbers · literal or {fact, default}) · kpis ($policies refs) ·
//    wake (graph-runner `trigger` block, predicates parsed by the trigger registry's own parser) · body (graph-runner v2
//    nodes/edges; TS bodies are named node kinds) · voice · memory · subs · budget · levels · optional v3 hook nodes.
//    lintAgentDir() = parse + validate + requires-vs-install + portability; compile result feeds the agent's existing
//    runtime (land-steward: StewardCards.goal). A refused agent.yaml is reported to the agent's L0, never silently skipped.
//
// 세 얼굴: 관측 = lint result (errors · warnings · compiled) · `eln loop agent lint <id>` · 판단 근거 = node-kinds.ts (what
// this install runs) ⊕ org duties ⊕ trigger parser · 수복과 인계 = refusalReport() → L0 mail (deduped by error digest).
import { loadCosCapacity } from '../../kit/cos-capacity/index.js';
import { liveOverlayPathFor, mergeOverlayText, readAgentOverlay } from './agent-overlay.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';
import { parse } from 'yaml';
import { graphDocument } from '../../graph-v2/graph-document.js';
import { isOrgAuthority, type OrgAuthority } from '../../org/org-contract.js';
import { DUTY_ROLES, orgDuty, type OrgDeps } from '../../org/org-map.js';
import { parsePredicate, parseWhen, type Predicate } from '../../loops/trigger-conditions.js';
import { parseFireSpec, type FireSpec } from '../../kit/fire/index.js';
import { registeredBodyActions } from '../registry.js';
import { BODYLESS_LINT, bodylessOrgans } from '../../kit/elan-resident/contract.js';
import { parseElanResident, type ElanResidentSpec } from '../../kit/elan-resident/spec.js';
import { parseCapabilities } from '../../kit/actor-resolve/index.js';
import { parseElanV2Spec, type ElanV2Spec } from '../../kit/elan-memory/index.js';
import { EXECUTOR, EXECUTOR_TAG, INSTALLED_KITS, SUB_KINDS, nodeKind } from './node-kinds.js';
import type { SmartAction } from './smart.js';
import { parseKpiRollup, type RollupSpec } from '../../kit/kpi/rollup.js';
import { parseResourceCheck, type ResourceCheckSpec } from './resource-check.js';
import { resolveAgentRights } from '../../kit/agent-rights/profile.js';
import { parseStateConverge, type ConvergeSpec } from './state-converge.js';
import { fleetDriverIds, parseAgentMode, parseTaskBlock, type AgentMode, type TaskSpec } from '../v5/task-spec.js';
import { parseWorkersTarget, type WorkersTarget } from './worker-watch-kind.js';
import { parseAgentScale, type AgentScalePolicy } from './agent-yaml-scale.js';
import { isObj, wakePeriod, resolveWakePolicies, str, strs } from './agent-yaml-values.js';
import { parseAgentAllow, parseAgentPorts } from './agent-ports.js';
import { oldFormText } from '../../graph-v2/graph-document.js';

/** The lint compares words of a graph and runs nothing, so it may read the graphs of a copy too. */
const shown = (file: string): unknown => graphDocument(readFileSync(file, 'utf8'), file, { justToShow: true });

export { SCALE_SHARD_KEYS, type AgentScalePolicy, type ScaleShardBy } from './agent-yaml-scale.js';

export const AGENT_API_VERSION = 'elanous/loop-agent@3';
export const AGENT_FILE = 'agent.yaml';
const ID_RE = /^[a-z][a-z0-9-]{0,62}$/u;
const SEAT_RE = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const SEMVER_RE = /^\d+\.\d+\.\d+$/u;
const REF_RE = /^\$policies\.([a-z][a-z0-9_]*)$/u;

export type PolicyValue = number | { readonly fact: string; readonly default?: number };
/** Inline values or the filename of a sibling YAML file containing the policy mapping. */
export type AgentPolicySource = Readonly<Record<string, PolicyValue>> | string;
/** `from` (JUDGE-BUTLER-V3-LISTED): where the KPI value is in the agent's tick file (dotted path · an array counts its length) —
 *  how `eln loop agent list|status` reads a v3 agent's KPI without its own door · absent = not read from the tick file.
 *  GUARDIAN-KPI-FROM: `from: { file, path, where }` — the same path in another JSON file of the agent home (a body whose snapshot
 *  is not last-tick.json, e.g. guardian last-pulse.json) · `where` (field → scalar) counts only the array rows that match. */
export type KpiWhere = Readonly<Record<string, string | number | boolean | null>>;
export interface AgentKpi {
  readonly name: string; readonly tier?: 'primary' | 'info'; readonly dir: 'at_least' | 'at_most'; readonly target: number; readonly unit: string; readonly ref: string | null; readonly from?: string | null;
  /** `from.file` — a JSON file name in the agent home (default last-tick.json) · `from.where` — count the array rows matching every field. */
  readonly fromFile?: string; readonly fromWhere?: KpiWhere;
  /** CODE-BODY-TO-KIND (kpi-voice kind): the breach key (state cursor · plan intent) and the breach line template (src/loop-agent/v3/kpi-voice.ts). */
  readonly key?: string; readonly breach?: string;
}
export interface AgentNode {
  readonly node_id: string;
  readonly kind: string;
  readonly optional: boolean;
  readonly max_visits?: number;
  readonly canaryKind?: string;
  readonly attribution?: string;
  readonly targetSelection?: unknown;
}
export interface AgentEdge { readonly from: string; readonly on: string; readonly map: Readonly<Record<string, string>> }
export interface AgentWake {
  /** Graph id the trigger registry runs (graphs/triggers/<id>.yaml = the tick shim `loop.from_agent` · or a legacy full trigger). */
  readonly registeredAs: string | null;
  /** `wake.trigger.condition` predicate — null when the wake is a cron. */
  readonly predicate: Predicate | null;
  /** `wake.trigger.cron` (5-field) — null when the wake is a condition. */
  readonly cron: string | null;
  readonly cooldownMin: number;
  readonly maxWaitMin: number | null;
  readonly onMaxWait: 'fire' | 'card';
  /** `wake.failure` (goal deadline · attempts · backoff) for the registry · absent = the registry defaults. */
  readonly failure: { readonly goalDeadlineMin: number | null; readonly maxAttempts: number | null; readonly backoffSec: readonly number[] } | null;
}
/** YAML-SUPERVISORS-RUNTIME: the v2 card fields that live only here — graphs/loop-agents/<id>/goal.yaml is GENERATED from them. */
export interface AgentCardBlock {
  readonly name: string; readonly role: string; readonly temperament: string; readonly values: readonly string[];
  readonly subject: string; readonly actions: readonly string[]; readonly wakeEvents: readonly string[]; readonly voiceRole: string;
  /** L0 seat when the org map cannot resolve supervisor.duty (the generated goal.yaml · a refused agent.yaml's fallback). */
  readonly fallbackSeat: string;
  readonly controlKpi?: string;
}
/** LOOP-AGENT-V3-SMART-2 «영혼»: the agent's soul as data (soul.md stays the long human card) — plan and voice load it. */
export interface AgentSoul {
  /** Why the agent exists (one sentence). */
  readonly purpose: string;
  readonly values: readonly string[];
  /** What it never does — the plan refuses an action whose id is named here (exact id). */
  readonly doNot: readonly string[];
  /** How it speaks (voice style). */
  readonly voice: string;
  /** Who it serves (seats · duties · roles). */
  readonly serves: readonly string[];
}
/** GUARDIAN-SUBS · DETECT-TO-ACTION: one detector of a sub — the normal state it looks for, the ordered normalize ladder (the
 *  sub's own action ids), the escalation (to owner | l0 | seat · SLA since detection) and whether it is out of policy (= escalate
 *  at once). `by` = another loop agent / trigger executes it (its own policies and case domain). */
export interface AgentSubDetector {
  readonly id: string; readonly normal: string; readonly normalize: readonly string[]; readonly outOfPolicy: string | null;
  readonly escalate: { readonly to: string; readonly slaMin: number | null } | null; readonly by: string | null;
}
/** A sub-loop agent: the short form {id · node · knowhow} or the full one (duty · rights · policies · KPI · cadence · detectors). */
export interface AgentSub {
  readonly id: string; readonly node: string; readonly knowhow: string | null;
  readonly name?: string | null; readonly duty?: string; readonly absorbs?: readonly string[]; readonly actions?: readonly string[];
  readonly policies?: readonly string[];
  readonly kpi?: { readonly text: string; readonly name: string | null; readonly dir: 'at_least' | 'at_most' | null; readonly target: number | null; readonly unit: string } | null;
  readonly everyMin?: number | null; readonly ttlMin?: number | null; readonly events?: readonly string[]; readonly detectors?: readonly AgentSubDetector[];
  /** a read of other agents' own KPI (kit/kpi rollup · src/kit/kpi/rollup.ts) — no wake: a silent peer is the trigger registry's */
  readonly kpiRollup?: RollupSpec | null;
  /** CODE-BODY-TO-KIND: the shared sub kind that runs this sub (SUB_KINDS · node-kinds.ts) — its params are the block named after it */
  readonly kind?: string | null;
  /** `kind: resource-check` params (src/loop-agent/v3/resource-check.ts) */
  readonly resourceCheck?: ResourceCheckSpec | null;
  /** `kind: state-converge` params (src/loop-agent/v3/state-converge.ts · spec ⊕ rights files inside the plugin dir) */
  readonly stateConverge?: ConvergeSpec | null;
  /** `kind: fire` params (src/kit/fire · inputs → potentials → fire → ladder) */
  readonly fire?: FireSpec | null;
  /** what the spawn line leases: the local hosts (heavy view) or nothing beyond this host */
  readonly resource?: 'hosts' | 'local';
}
export interface CompiledAgent {
  readonly workers?: WorkersTarget;
  readonly id: string; readonly address: string; readonly name: string; readonly version: string; readonly description: string;
  readonly rank: string;
  /** Optional loop-voice grade or route id used by the Elan brain resolver. */
  readonly brain?: string | null;
  /** L0 by org duty (portable) · a literal seat (warned) · or `liaison: up` = one step up graphs/policies/liaison-map.yaml
   *  (SELF-ESCALATION-GUARD — for an agent that itself holds the duty it would escalate by, e.g. TRAIN-MANAGER = landing). */
  readonly supervisor: { readonly duty?: string; readonly seat?: string; readonly liaison?: 'up' };
  /** LOOP-AGENT-SPACE (대표 11-30 08:2x): the els space this agent is a member of (its tab · its `els ls` row) · null = the space of
   *  its L0 seat (src/org/org-map.ts orgSpaceOfSeat — read through src/kit/supervisor-index/owners.ts loopMembership). */
  readonly space?: string | null;
  readonly goal: string;
  /** Resolved numbers (facts read now, defaults when a fact is absent). Verdict-class lists stay in the yaml; consumers read them there. */
  readonly policies: Readonly<Record<string, number>>;
  readonly kpis: readonly AgentKpi[];
  readonly doneWhen: readonly string[];
  readonly neverAuto: readonly string[];
  readonly wake: AgentWake;
  readonly body: { readonly entry: string; readonly terminal: readonly string[]; readonly nodes: readonly AgentNode[]; readonly edges: readonly AgentEdge[] };
  readonly voice: { readonly channel: string; readonly speakOn: readonly string[]; readonly breachLineEveryMin: number | null; readonly mail: string; readonly terminalOwner: boolean; readonly perHourMax: number;
    /** kpi-voice kind: the channel line around one breach · the L0 decision card when the plan escalates (templates). */
    readonly line?: string; readonly l0Card?: string;
    /** LOOP-VOICE-MODEL (대표 12-01 11:4x): a resource-facts route id (e.g. `grok` · `glm-openrouter`) — this agent's voice only. */
    readonly model?: string;
    /** VOICE-TURN-BUDGET: the whole voice turn's budget in seconds (0 = the role-llm per-candidate 120s default) —
     * a one-shot tick must finish inside its trigger recipe budget even when every endpoint stalls. */
    readonly timeoutS: number;
    /** GUARDIAN-FULL-ELAN (kit/mail-door/voice-door): lines to the L0 / OP pass only when their key starts with a first_class prefix ·
     *  every other line goes to `to` (the COS door · its 30-min bundle). Absent = today's behaviour. */
    readonly door?: { readonly to: string; readonly firstClass: readonly string[] } };
  readonly subs: readonly AgentSub[];
  readonly budget: { readonly llmTurnsPerHour: number };
  readonly levels: { readonly start: string; readonly values: readonly string[] };
  /** v3 `actions:` — what the plan node may choose (LOOP-AGENT-V3-SMART) · empty when the agent declares none. */
  readonly actions: readonly SmartAction[];
  readonly soulText: string;
  /** `soul:` block (required — LOOP-AGENT-V3-SMART-2). */
  readonly soul: AgentSoul;
  readonly knowhowText: string;
  /** `card:` — present for the v2-shell supervisors (goal.yaml generated from this file) · null otherwise. */
  readonly card: AgentCardBlock | null;
  /** CONTEXT-BUS-FEDERATION ③ `bus:` — the mail kinds the `bus-post` node posts to the L0's bus space · null = none declared. */
  readonly bus?: { readonly notices: readonly string[] } | null;
  readonly authorityProfile?: OrgAuthority;
  /** SUPERVISORS-EXECUTE-NOT-PROPOSE `execution_authority:` — the bounded, reversible acts this agent runs itself · null = none declared. */
  readonly authority?: AgentAuthority | null;
  /** LOOP-AGENT-DEMOTE (D18): the graphs this supervisor owns and the KPI it keeps for each — each graph's `supervisors:` names
   *  `loop:<id>@<major>` back (lint checks the pair). Empty = it supervises no declared graph. */
  readonly supervises?: readonly AgentSupervises[];
  /** LOOP-AGENT-SCALE-OUT: declarative horizontal scale-out policy (queue_age_target_min · max_parallel · per_host · shard_by · lease_ttl_min). */
  readonly scale?: AgentScalePolicy | null;
  /** LOOP-AGENT-MEMORY v3.4: 5-layer memory contract (subscribe_roles · lesson_to_policy_after · effect_window). */
  readonly memory?: AgentMemoryConfig | null;
  /** SHADOW-AGREEMENT-OBSERVE: declarative shadow-agreement observation config (target_seat · categories · sources · thresholds). */
  readonly shadowAgreement?: AgentShadowAgreementSpec | null;
  /** LOOP-AGENT-V5-TASK-MODE: resident (v3/v4 · the default) | task (a cell template — instances wake, finish, sleep). */
  readonly mode?: AgentMode;
  /** `task:` block of a task template (src/loop-agent/v5/task-spec.ts) · null for a resident agent. */
  readonly task?: TaskSpec | null;
  /** The task template's domain pack text (task.domain_pack inside the package) · '' = the minimal pack. */
  readonly domainPackText?: string;
  /** The Elan pack's workflow text (graph runner v2 YAML next to the pack) · '' = the default one-work-step workflow. */
  readonly workflowText?: string;
  /** DSP-TO-ELAN: `elan:` of a resident Elan (src/kit/elan-resident · self-check ⊕ brain organs wrap the body) · absent = none. */
  readonly elan?: ElanResidentSpec | null;
  /** ELAN-V2: `v2:` autonomy contract memory hook (`kit:elan-memory.after-outcome`) · absent = legacy non-v2 agent. */
  readonly v2?: ElanV2Spec | null;
  /** SUPER-ELAN-GRADE-GATE (B1): 'super' only when declared and the gate passed (a refused file never compiles) · else 'observer'. */
  readonly grade?: 'super' | 'observer';
}
export interface AgentMemoryConfig {
  readonly subscribeRoles: readonly string[];
  readonly lessonToPolicyAfter: number;
  readonly effectWindow: number;
}
export const SHADOW_AGREEMENT_SOURCE_KINDS = ['seat-mail', 'land-ledger', 'repair-lane'] as const;
export type ShadowAgreementSourceKind = (typeof SHADOW_AGREEMENT_SOURCE_KINDS)[number];
export interface ShadowAgreementSourceSpec {
  readonly kind: ShadowAgreementSourceKind;
  readonly category: string;
}
export interface AgentShadowAgreementSpec {
  readonly targetSeat: string;
  readonly inScopeCategories: readonly string[];
  readonly outOfScopeOwners: Readonly<Record<string, string>>;
  readonly sources: readonly ShadowAgreementSourceSpec[];
  readonly minSamples: number;
  readonly agreementMinPct: number;
  readonly windowH: number;
  readonly maxPerTick: number;
  readonly minModelIntervalMin: number;
}
/** One `supervises:` row: the graph id (graphs/triggers/<graph>.yaml unless `file:` names another graphs/ path) ⊕ the KPIs kept. */
export interface AgentSupervises { readonly graph: string; readonly file: string | null; readonly kpis: readonly string[] }
/** SUPERVISORS-EXECUTE-NOT-PROPOSE (대표 11-28 17:3x «자동으로 돌아가게 = 루프 에이전트들이 본인 임무를 문제없이 해내는 것»):
 *  `executes` = declared actions the agent runs itself (no proposal waiting on a coordinator) · `undo` = each one's reverse
 *  action · `limits` = the policies that bound it (caps · TTL · grace) · `respectHold` = an active HOLD over the target stops it. */
export interface AgentAuthority { readonly executes: readonly string[]; readonly undo: Readonly<Record<string, string>>; readonly limits: readonly string[]; readonly respectHold: boolean }
export interface LintResult { readonly ok: boolean; readonly id: string | null; readonly errors: string[]; readonly warnings: string[]; readonly compiled: CompiledAgent | null; readonly rightsProfile?: string;
  /** AGENT-POLICY-OVERLAY: the live overlay merged into `compiled` (absent = the shipped agent.yaml alone). */
  readonly overlay?: { readonly path: string; readonly keys: readonly string[] } }

export interface LintEnv {
  readonly parseYaml?: (text: string) => unknown;
  /** Named facts for `{fact: …}` policy values (resource facts / trigger facts). Absent → default (warning) or error. */
  readonly facts?: (name: string) => number | undefined;
  /** Where graphs/triggers/<registered_as>.yaml lives (wake drift check). Absent dir / file → warning only. */
  readonly triggersDir?: string;
  /** Override what the install provides (sim: «missing kit» case). */
  readonly installedKits?: readonly string[];
  readonly nodeKindOk?: (kind: string) => boolean;
  /** AGENT-POLICY-OVERLAY: the live `policies:` overlay merged over the shipped file — undefined = this instance's
   *  <state>/loop-agents/<id>/agent.overlay.yaml · a path = that file · false = the shipped file alone (gen · parity). */
  readonly overlayPath?: string | false;
  /** LOOP-AGENT-V5-TASK-MODE: the fleet driver ids a task template's capsule ladder may name · absent = graphs/policies/worker-fleet.yaml. */
  readonly fleetDrivers?: readonly string[];
}

/** LAND-TARGET-50 (policy integrity · one source): a policy written `$targets.<key>` is the standing hourly target in
 *  graphs/policies/throughput-targets.yaml (`targets:` · lands_per_hour · greens_per_hour) — an agent KPI floor that mirrors the
 *  target follows it instead of carrying a stale literal (12-07: agent.yaml said 20 while 대표 asked 50/h). Unreadable → null. */
export const TARGET_REF_RE = /^\$targets\.([a-z][a-z0-9_]*)$/u;
const TARGET_DROP_REF_RE = /^\$targets\.([a-z][a-z0-9_]*) \* \$targets\.drop\.below_ratio$/u;
/** Resolve both values from one snapshot; malformed or unreadable policy is unknown. */
export function standingThroughputDropTarget(key: string, path = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'throughput-targets.yaml')): number | null {
  try {
    const doc = parse(readFileSync(path, 'utf8')) as { targets?: Record<string, unknown>; drop?: { below_ratio?: unknown } } | null;
    const target = doc?.targets?.[key];
    const ratio = doc?.drop?.below_ratio;
    if (typeof target !== 'number' || !Number.isFinite(target) || target <= 0 || typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return null;
    const product = target * ratio;
    return Number.isFinite(product) ? product : null;
  } catch { return null; }
}
export function standingThroughputTarget(key: string, path = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'throughput-targets.yaml')): number | null {
  try {
    const doc = parse(readFileSync(path, 'utf8')) as { targets?: Record<string, unknown> } | null;
    const v = doc?.targets?.[key];
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  } catch { return null; }
}

/** The repo's worker-fleet policy drivers (task templates name ladder rungs from it). */
function installedFleetDrivers(): string[] {
  const p = join(import.meta.dir, '..', '..', '..', 'graphs', 'policies', 'worker-fleet.yaml');
  try { return existsSync(p) ? fleetDriverIds(readFileSync(p, 'utf8')) : []; } catch { return []; }
}

/** Portability: values that only make sense on one install (absolute paths · home · emails · tailnet / IP hosts). */
function nonPortable(s: string): string | null {
  if (/^(\/[\w.-]+\/|~\/|~$|[A-Za-z]:\\)/u.test(s)) return 'absolute or home path'; // «/h» (a unit) is not a path
  if (/[\w.+-]+@[A-Za-z][\w-]*\.[A-Za-z][\w.]*/u.test(s)) return 'email / account'; // «loop-agent@3.1» (executor) is not an email
  if (/\.ts\.net\b|\b\d{1,3}(\.\d{1,3}){3}\b|\blocalhost\b/u.test(s)) return 'host address';
  return null;
}
function walkStrings(v: unknown, at: string, out: Array<{ at: string; s: string }>): void {
  if (typeof v === 'string') out.push({ at, s: v });
  else if (Array.isArray(v)) v.forEach((x, i) => walkStrings(x, `${at}[${i}]`, out));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) walkStrings(x, at ? `${at}.${k}` : k, out);
}

/** A ref inside the agent dir (soul.md · knowhow.md): relative, no `..`, must exist. */
function readRef(dir: string, ref: string, at: string, errors: string[]): string {
  if (!ref) return '';
  const n = normalize(ref);
  if (isAbsolute(ref) || n.startsWith('..')) { errors.push(`${at}: ref ${ref} must stay inside the agent dir (portable package)`); return ''; }
  const p = join(dir, n);
  if (!existsSync(p)) { errors.push(`${at}: ref ${ref} not found in the agent dir`); return ''; }
  return readFileSync(p, 'utf8');
}

/** Resolve a single mapping from a sibling file. Module contents are never expanded recursively. */
function readAgentMapping(dir: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (!/^[a-zA-Z0-9_-]+\.ya?ml$/u.test(value) || value === AGENT_FILE) {
    throw new Error('expected a sibling YAML filename other than agent.yaml');
  }
  const file = join(realpathSync(dir), value);
  if (realpathSync(file) !== file) throw new Error('module file must not be a symlink');
  const mapping: unknown = parse(readFileSync(file, 'utf8'));
  if (!isObj(mapping)) throw new Error('expected a YAML mapping');
  return mapping;
}

/** Top-level agent.yaml keys something reads: this compiler, plus keys a node kind or the loop runtime reads from the raw file
 *  (absorbs · canary · doors · mail_queue · memory_steward · obligations · phase · rights_turn · threads). A new field joins here
 *  in the same PR as its reader. */
const AGENT_TOP_KEYS: ReadonlySet<string> = new Set([
  'apiVersion', 'manifest', 'identity', 'soul', 'mode', 'task', 'brain', 'supervisor', 'space', 'goal', 'policies', 'kpis', 'done_when', 'never_auto',
  'wake', 'body', 'voice', 'subs', 'budget', 'levels', 'actions', 'card', 'bus', 'authority', 'execution_authority', 'supervises', 'scale', 'shadow_agreement',
  'memory', 'rights', 'absorbs', 'canary', 'doors', 'mail_queue', 'memory_steward', 'obligations', 'phase', 'rights_turn', 'threads',
  // read outside this linter: `contract` (eln federation lint · src/kit/pipeline · #42063) · `receptors` (world guide via nexus · #42092)
  'contract', 'receptors',
  // Read and validated by the Elan simulation runner, including for graph-only agents.
  'simulation',
  // SUPER-ELAN-GRADE-GATE (B1): `grade: super` = the gate in kit/elan-grade (refused when the v2 contract is missing)
  'grade',
  // Review tick bounds are read by review-loop-kind, outside the fallback card and its phase policies.
  'review_tick_actions',
  // DSP-TO-ELAN: `elan` (resident Elan organs · src/kit/elan-resident — parsed below)
  'elan', 'workers',
  // CORE-ELAN-DUTY-SLA-RECOVERY: `homeostasis` (duties ⊕ SLA ⊕ self-heal ⊕ deputy · read by src/kit/homeostasis — its own gate
  // `eln loop homeostasis gate` validates it, so a broken block never refuses the agent itself)
  'homeostasis',
  // COORD-PROBE-30M: `diagnosis` (the diagnosis elan's own table pointer — `table` → read by src/loop-agent/v3/coord-homeostasis-kind.ts ·
  // kept apart from `homeostasis`, which is the shared duty/SLA contract above)
  'diagnosis',
  // ACTOR-RESOLVE: `capabilities` (verbs × domains × doors × KPIs this elan can move · read by src/kit/actor-resolve — validated below)
  'capabilities',
  // ELAN-V2: `v2` contract block carrying `memory.write_hook` (read by src/kit/elan-memory)
  'v2',
  // CANVAS-HIRE-ELAN: `ports` (body role · brain · browser session — absent = Auto) ⊕ `allow` (skills) · src/loop-agent/v3/agent-ports.ts
  'ports', 'allow',
  // HQ-CPU-BUDGET (src/kit/hq-cpu-budget/index.ts) ⊕ COS-LOOP-V4 stall_watch (src/kit/loop-threads/index.ts)
  'hq_cpu_budget', 'stall_watch',
]);

/** Parse + validate one agent.yaml text. `dir` resolves local refs. Never throws. */
export function lintAgentYaml(text: string, dir: string, env: LintEnv = {}): LintResult {
  const errors: string[] = []; const warnings: string[] = [];
  const parseYaml = env.parseYaml ?? parse;
  let j: Record<string, unknown>;
  try { const v = parseYaml(text); j = isObj(v) ? v : {}; } catch (e) { return { ok: false, id: null, errors: [`bad yaml — ${e instanceof Error ? e.message : String(e)}`], warnings, compiled: null }; }
  for (const field of ['scale', 'execution_authority'] as const) {
    if (typeof j[field] !== 'string') continue;
    try { j = { ...j, [field]: readAgentMapping(dir, j[field]) }; }
    catch (e) { errors.push(`${field}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  if (j.apiVersion !== AGENT_API_VERSION) errors.push(`apiVersion must be ${AGENT_API_VERSION} (got ${String(j.apiVersion ?? '—')})`);
  // ELAN-V5 S8.e: a top-level key nobody reads (a typo · a field not built yet) used to pass silently — now one warning each.
  for (const k of Object.keys(j)) if (!AGENT_TOP_KEYS.has(k)) warnings.push(`${k}: unknown top-level key — nothing reads it (typo, or a field that is not built)`);
  if (j.capabilities !== undefined) errors.push(...parseCapabilities(j.capabilities).errors);
  parseAgentPorts(j.ports, errors);
  parseAgentAllow(j.allow, errors);
  const v2Parsed = parseElanV2Spec(j.v2);
  if (v2Parsed.errors.length) errors.push(...v2Parsed.errors);
  // SUPER-ELAN-GRADE-GATE (B1): a declared super grade must pass G1–G7 — else the file is refused (never a super Elan by label)
  if (j.grade !== undefined && j.grade !== 'super' && j.grade !== 'observer') errors.push('grade must be super or observer');
  {
    const { superGradeGaps, superPowersUsed } = require('../../kit/elan-grade/index.js') as typeof import('../../kit/elan-grade/index.js');
    if (j.grade === 'super') {
      const gaps = superGradeGaps(j);
      if (gaps.length) errors.push(`grade super refused: ${gaps.join(' · ')} missing (kit/elan-grade · B1)`);
    } else {
      const used = superPowersUsed(j);
      if (used.length) errors.push(`authority super needs grade: super — ${used.join(' · ')} used without it (kit/elan-grade · B1)`);
    }
  }

  // ── identity ──
  const ident = isObj(j.identity) ? j.identity : {};
  const id = str(ident.id);
  if (!ID_RE.test(id)) errors.push(`identity.id must match ${ID_RE}`);
  const address = (str(ident.address) || id.toUpperCase()).toUpperCase();
  if (!SEAT_RE.test(address)) errors.push(`identity.address ${address} is not a mail address`);
  // ── mode (LOOP-AGENT-V5-TASK-MODE): absent = resident — every v3/v4 agent.yaml is unchanged ──
  const mode = parseAgentMode(j.mode, errors);
  const brain = j.brain === undefined || j.brain === null ? null : j.brain;
  if (brain !== null && (typeof brain !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(brain))) errors.push('brain must be a grade or route id matching /^[a-z][a-z0-9-]*$/');

  // ── manifest (plugin package) ──
  const man = isObj(j.manifest) ? j.manifest : {};
  const name = str(man.name); const version = str(man.version);
  if (!name) errors.push('manifest.name is required');
  if (!SEMVER_RE.test(version)) errors.push(`manifest.version must be semver x.y.z (got ${version || '—'})`);
  const req = isObj(man.requires) ? man.requires : {};
  const exec = /^([a-z-]+)@(\d+)(?:\.(\d+))?$/u.exec(str(req.executor));
  if (!exec) errors.push(`manifest.requires.executor must be like ${EXECUTOR.name}@${EXECUTOR.major}`);
  else if (exec[1] !== EXECUTOR.name || Number(exec[2]) !== EXECUTOR.major || Number(exec[3] ?? 0) > EXECUTOR.minor)
    errors.push(`requires executor ${str(req.executor)} — this install runs ${EXECUTOR_TAG}`);
  const kits = env.installedKits ?? INSTALLED_KITS;
  for (const k of strs(req.kits)) if (!kits.includes(k)) errors.push(`requires kit ${k} — not installed here (installed: ${kits.join(', ') || 'none'})`);
  const reqKinds = new Set(strs(req.node_kinds));
  const reqFacts = new Set(strs(req.facts));
  const prov = isObj(man.provides) ? man.provides : {};
  if (str(prov.agent) !== id) errors.push(`manifest.provides.agent must equal identity.id (${id})`);
  if (name && name !== id) warnings.push(`manifest.name ${name} ≠ identity.id ${id}`);

  // ── supervisor (L0) by duty ──
  const sup = isObj(j.supervisor) ? j.supervisor : {};
  const supervisor: { duty?: string; seat?: string; liaison?: 'up' } = {};
  if (sup.liaison !== undefined) {
    if (str(sup.liaison) !== 'up') errors.push(`supervisor.liaison ${str(sup.liaison)} — only «up» (one step up liaison-map.yaml)`);
    else if (str(sup.duty) || str(sup.seat)) errors.push('supervisor.liaison: up names the L0 by itself — drop supervisor.duty/seat');
    else supervisor.liaison = 'up';
  } else if (str(sup.duty)) {
    if (!Object.hasOwn(DUTY_ROLES, str(sup.duty))) errors.push(`supervisor.duty ${str(sup.duty)} is not an org duty`);
    supervisor.duty = str(sup.duty);
  } else if (SEAT_RE.test(str(sup.seat).toUpperCase())) {
    supervisor.seat = str(sup.seat).toUpperCase();
    warnings.push(`supervisor.seat ${supervisor.seat} is a seat id — use supervisor.duty to stay portable`);
  } else errors.push('supervisor.duty (org duty) is required — an agent without an L0 is unaccountable');

  // ── space (membership · optional) — an els space name (OP · SUP · HND …), never a host or path ──
  const space = j.space === undefined || j.space === null ? null : str(j.space).toUpperCase();
  if (space !== null && !SEAT_RE.test(space)) errors.push(`space ${JSON.stringify(j.space)} is not an els space name (${SEAT_RE})`);

  // ── rights (COORDINATOR-RIGHTS-PROFILE · optional) — the shared rights profile ⊕ this agent's own rows (kit/agent-rights/profile) ──
  const rights = resolveAgentRights(j.rights, dir, undefined, parseYaml);
  errors.push(...rights.errors);
  const rightsProfile = rights.rights?.profile.id;

  // ── policies (the only numbers) ──
  const policies: Record<string, number> = {};
  let policySource = j.policies;
  if (typeof policySource === 'string') {
    try {
      if (!/^[a-zA-Z0-9_-]+\.ya?ml$/u.test(policySource)) throw new Error('expected a sibling YAML filename');
      const agentDir = realpathSync(dir);
      const file = join(agentDir, policySource);
      if (realpathSync(file) !== file) throw new Error('policy file must not be a symlink');
      policySource = parse(readFileSync(file, 'utf8')) as unknown;
      if (!isObj(policySource)) throw new Error('expected a mapping of policy names to values');
    } catch (e) {
      errors.push(`policies: ${e instanceof Error ? e.message : String(e)}`);
      policySource = undefined;
    }
  }
  const rawPol = isObj(policySource) ? policySource : {};
  for (const [k, v] of Object.entries(rawPol)) {
    if (!/^[a-z][a-z0-9_]*$/u.test(k)) { errors.push(`policies.${k}: bad name`); continue; }
    if (typeof v === 'number' && Number.isFinite(v)) {
      if (k === 'lands_per_hour_min') {
        errors.push(`policies.${k}: literal ${v} is forbidden — use $targets.lands_per_hour * $targets.drop.below_ratio`);
      } else {
        policies[k] = v;
      }
      continue;
    }
    if (v === '$cos-capacity.op_wakes_per_hour_max') {
      try { policies[k] = loadCosCapacity().budget.op_wakes_per_hour_max; }
      catch (error) { errors.push(`policies.${k}: ${String(error)}`); }
      continue;
    }
    if (typeof v === 'string' && v.startsWith('$stage.')) {
      const { loadLiaisonMap } = require('../../kit/liaison/index.js') as typeof import('../../kit/liaison/index.js');
      const want = loadLiaisonMap()?.kpiTree.stages.find(s => s.kpi === v.slice('$stage.'.length))?.want;
      const target = want && ('at_most' in want ? want.at_most : want.at_least);
      if (typeof target !== 'number' || !Number.isFinite(target)) errors.push(`policies.${k}: missing bound for ${v}`);
      else policies[k] = Math.max(0, target);
      continue;
    }
    const dm = TARGET_DROP_REF_RE.exec(str(v));
    if (dm) {
      const got = standingThroughputDropTarget(dm[1]!);
      if (got === null) errors.push(`policies.${k}: ${str(v)} cannot be resolved from throughput-targets.yaml`);
      else policies[k] = got;
      continue;
    }
    const tm = TARGET_REF_RE.exec(str(v));
    if (tm) {
      const got = standingThroughputTarget(tm[1]!);
      if (got === null) errors.push(`policies.${k}: ${str(v)} is not a positive number in graphs/policies/throughput-targets.yaml targets`);
      else policies[k] = got;
      continue;
    }
    if (isObj(v) && str(v.fact)) {
      const fact = str(v.fact);
      if (!reqFacts.has(fact)) errors.push(`policies.${k}: fact ${fact} is not declared in manifest.requires.facts`);
      const got = env.facts?.(fact);
      const dflt = typeof v.default === 'number' && Number.isFinite(v.default) ? v.default : undefined;
      if (typeof got === 'number' && Number.isFinite(got)) policies[k] = got;
      else if (dflt !== undefined) { policies[k] = dflt; warnings.push(`policies.${k}: fact ${fact} not available here — default ${dflt}`); }
      else errors.push(`policies.${k}: fact ${fact} not available and no default`);
      continue;
    }
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && /^[a-z][a-z0-9-]*$/u.test(x))) {
      // LAND-DECIDE-BUDGET-STARVE: a verdict-class list is not a number. Land consumers read the yaml directly
      // (liveLandDeskDeps). Keeping it out of the number map stops the exported policy type from widening every caller.
      continue;
    }
    errors.push(`policies.${k}: must be a number, $targets.<key>, {fact, default} or a verdict-class list`);
  }
  const used = new Set<string>();
  const resolve = (v: unknown, at: string): { n: number; ref: string | null } | null => {
    if (typeof v === 'number' && Number.isFinite(v)) { warnings.push(`${at}: literal ${v} — put numbers under policies:`); return { n: v, ref: null }; }
    const m = REF_RE.exec(str(v));
    if (!m) { errors.push(`${at}: must be $policies.<name>`); return null; }
    used.add(m[1]!);
    if (!Object.hasOwn(policies, m[1]!)) { errors.push(`${at}: missing policy ref $policies.${m[1]}`); return null; }
    const got = policies[m[1]!];
    if (typeof got !== 'number') { errors.push(`${at}: $policies.${m[1]} is not a number`); return null; }
    return { n: got, ref: m[1]! };
  };

  // ── kpis ──
  const kpis: AgentKpi[] = [];
  (Array.isArray(j.kpis) ? j.kpis : []).forEach((raw, i) => {
    const k = isObj(raw) ? raw : {}; const at = `kpis[${i}]`;
    const kn = str(k.name);
    if (!/^[a-z][a-z0-9_]*$/u.test(kn)) { errors.push(`${at}.name is required`); return; }
    const dir = k.at_least !== undefined ? 'at_least' : k.at_most !== undefined ? 'at_most' : null;
    if (!dir) { errors.push(`${at}: needs at_least | at_most`); return; }
    const r = resolve(k[dir], `${at}.${dir}`);
    const fo = isObj(k.from) ? k.from : null;
    const from = k.from === undefined ? null : str(fo ? fo.path : k.from);
    if (from !== null && !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/u.test(from)) { errors.push(`${at}.from must be a dotted field path into the tick file (e.g. kpi.landsLastHour)`); return; }
    const fromFile = fo && fo.file !== undefined ? str(fo.file) : '';
    if (fo && fo.file !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/u.test(fromFile)) { errors.push(`${at}.from.file must be a JSON file name in the agent home (e.g. last-pulse.json)`); return; }
    let fromWhere: Record<string, string | number | boolean | null> | null = null;
    if (fo && fo.where !== undefined) {
      if (!isObj(fo.where) || !Object.keys(fo.where).length || Object.entries(fo.where).some(([f, v]) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(f) || (v !== null && !['string', 'number', 'boolean'].includes(typeof v)))) {
        errors.push(`${at}.from.where must map field names to scalars (e.g. { ok: false })`); return;
      }
      fromWhere = { ...(fo.where as Record<string, string | number | boolean | null>) };
    }
    if (fo && Object.keys(fo).some(f => !['file', 'path', 'where'].includes(f))) { errors.push(`${at}.from takes only file · path · where`); return; }
    const key = str(k.key); const breach = str(k.breach);
    if (key && !ID_RE.test(key)) { errors.push(`${at}.key ${key} is not a breach key (${ID_RE})`); return; }
    const tierRaw = k.tier === undefined ? undefined : str(k.tier);
    if (tierRaw !== undefined && tierRaw !== 'primary' && tierRaw !== 'info') { errors.push(`${at}.tier must be primary | info`); return; }
    if (r) kpis.push({ name: kn, ...(tierRaw ? { tier: tierRaw } : {}), dir, target: r.n, unit: str(k.unit), ref: r.ref, ...(from ? { from } : {}), ...(fromFile ? { fromFile } : {}), ...(fromWhere ? { fromWhere } : {}), ...(key ? { key } : {}), ...(breach ? { breach } : {}) });
  });
  if (!kpis.length) errors.push('kpis: at least one KPI (the L0 is responsible for it)');
  for (const kn of strs(prov.kpis)) if (!kpis.some(k => k.name === kn)) errors.push(`manifest.provides.kpis names ${kn} but kpis: has no such KPI`);

  // ── wake (graph-runner trigger block · the registry's own predicate parser) ──
  let wake: AgentWake | null = null;
  const w = isObj(j.wake) ? j.wake : {};
  const trig = isObj(w.trigger) ? w.trigger : null;
  const cond = trig && isObj(trig.condition) ? trig.condition : null;
  const cron = trig && typeof trig.cron === 'string' ? trig.cron.trim() : null;
  const wf = isObj(w.failure) ? w.failure : null;
  const failure = wf ? { goalDeadlineMin: typeof wf.goal_deadline_min === 'number' ? wf.goal_deadline_min : null, maxAttempts: typeof wf.max_attempts === 'number' ? wf.max_attempts : null,
    backoffSec: Array.isArray(wf.backoff_sec) ? wf.backoff_sec.filter((n): n is number => typeof n === 'number' && n >= 0) : [] } : null;
  if (mode === 'task' && !trig) {
    // a task template wakes when a parent instantiates it — no trigger of its own (a task template MAY also declare one)
    wake = { registeredAs: null, predicate: null, cron: null, cooldownMin: 0, maxWaitMin: null, onMaxWait: 'fire', failure };
  } else if (!cond === !cron) errors.push('wake.trigger needs exactly one of cron (5 fields) | condition (predicate | when · cooldown_min · max_wait_min)');
  else if (cron) {
    if (cron.split(/\s+/u).length !== 5) errors.push(`wake.trigger.cron must be a 5-field cron (got «${cron}»)`);
    else wake = { registeredAs: str(w.registered_as) || null, predicate: null, cron, cooldownMin: 0, maxWaitMin: null, onMaxWait: 'fire', failure };
  } else if (cond) {
    try {
      if ((cond.predicate === undefined) === (cond.when === undefined)) throw new Error('condition needs exactly one of predicate | when');
      const predicate = cond.when !== undefined ? parseWhen(cond.when, 'wake.trigger.condition.when') : parsePredicate(resolveWakePolicies(cond.predicate, policies), 'wake.trigger.condition.predicate');
      wake = { registeredAs: str(w.registered_as) || null, predicate, cron: null, cooldownMin: typeof cond.cooldown_min === 'number' ? cond.cooldown_min : 0,
        maxWaitMin: wakePeriod(cond.max_wait_min), onMaxWait: cond.on_max_wait === 'card' ? 'card' : 'fire', failure };
    } catch (e) { errors.push(`wake: ${e instanceof Error ? e.message : String(e)}`); }
  }
  if (wake?.registeredAs) {
    const tf = env.triggersDir ? join(env.triggersDir, `${wake.registeredAs}.yaml`) : null;
    if (!tf || !existsSync(tf)) warnings.push(`wake.registered_as ${wake.registeredAs}: no trigger file here — the registry does not run this agent on this install yet`);
    else {
      try {
        const doc = shown(tf) as { graph_id?: string; loop?: { from_agent?: string; trigger?: { condition?: Record<string, unknown>; cron?: string } } };
        if (doc.loop?.from_agent !== undefined) {
          // YAML-SUPERVISORS-RUNTIME: the shim runs this agent and has no trigger of its own — the wake above is the one definition
          if (doc.loop.from_agent !== id) errors.push(`${wake.registeredAs}.yaml: loop.from_agent ${String(doc.loop.from_agent)} ≠ ${id}`);
          if (doc.graph_id !== wake.registeredAs) errors.push(`${wake.registeredAs}.yaml: graph_id ${String(doc.graph_id)} ≠ wake.registered_as`);
          if (doc.loop.trigger !== undefined) errors.push(`two trigger definitions: ${wake.registeredAs}.yaml still has loop.trigger — the wake lives only in agent.yaml`);
        } else if (wake.predicate) {
          // a legacy full trigger file (not a shim): its condition must equal this wake
          const c = doc.loop?.trigger?.condition ?? {};
          const theirs = c.when !== undefined ? parseWhen(c.when) : parsePredicate(c.predicate);
          const same = JSON.stringify(theirs) === JSON.stringify(wake.predicate) && (c.cooldown_min ?? 0) === wake.cooldownMin && (c.max_wait_min ?? null) === wake.maxWaitMin;
          if (!same) errors.push(`wake drift: agent.yaml wake ≠ ${wake.registeredAs}.yaml trigger condition (one source of truth — fix one of them)`);
        } else if ((doc.loop?.trigger?.cron ?? '').trim() !== wake.cron) errors.push(`wake drift: agent.yaml wake cron ≠ ${wake.registeredAs}.yaml trigger cron`);
      } catch (e) { errors.push(`wake.registered_as ${wake.registeredAs}: trigger file unreadable — ${e instanceof Error ? e.message : String(e)}`); }
    }
  }

  // ── task (LOOP-AGENT-V5-TASK-MODE): the Elan knobs — every number a $policies ref ──
  let task: TaskSpec | null = null; let domainPackText = ''; let workflowText = ''; let workflowFile = '';
  if (mode === 'task') {
    const { parseElanPack, parseElanWorkflow } = require('../v5/elan-pack.js') as typeof import('../v5/elan-pack.js');
    task = parseTaskBlock(j.task, (v, a) => resolve(v, a)?.n ?? null, env.fleetDrivers ?? installedFleetDrivers(), errors);
    if (task?.domainPack) domainPackText = readRef(dir, task.domainPack, 'task.domain_pack', errors);
    const pk = parseElanPack(domainPackText, id);
    for (const e of pk.errors) errors.push(`task.domain_pack: ${e}`);
    if (pk.pack?.workflow && task?.domainPack) {
      const packDir = task.domainPack.includes('/') ? task.domainPack.slice(0, task.domainPack.lastIndexOf('/') + 1) : '';
      workflowText = readRef(dir, `${packDir}${pk.pack.workflow}`, 'Elan pack workflow', errors);
      workflowFile = join(dir, `${packDir}${pk.pack.workflow}`);
    }
    if (workflowText) {   // kept in the old form: an Elan edits this text into its own next version, away from the file that says whose it is
      try { workflowText = oldFormText(workflowText, workflowFile); } catch { /* the reader below says what is wrong */ }
    }
    if (workflowText) for (const e of parseElanWorkflow(workflowText).errors) errors.push(`Elan pack workflow: ${e}`);
  } else if (j.task !== undefined) errors.push('task: is only read with mode: task');

  // ── elan (DSP-TO-ELAN): a resident Elan's organs — self-check ⊕ brain (src/kit/elan-resident) · numbers are $policies refs ──
  let elan: ElanResidentSpec | null = null;
  if (j.elan !== undefined) {
    if (mode !== 'resident') errors.push('elan: is the resident Elan block (a task template carries task:)');
    const r = parseElanResident(j.elan, (v, a) => resolve(v, a)?.n ?? null, 'elan');
    errors.push(...r.errors); elan = r.spec;
  }

  // ── card (v2 card fields · goal.yaml is generated from them) ──
  let card: AgentCardBlock | null = null;
  if (isObj(j.card)) {
    const c = j.card;
    const actions = strs(c.actions);
    if (!actions.length) errors.push('card.actions needs at least one reversible action (the v2 card rights)');
    const fallbackSeat = str(c.fallback_seat).toUpperCase();
    if (!SEAT_RE.test(fallbackSeat)) errors.push('card.fallback_seat must be a seat id (the L0 when the org map cannot resolve supervisor.duty)');
    const controlKpi = str(c.control_kpi);
    if (c.control_kpi !== undefined && !kpis.some(kpi => kpi.name === controlKpi)) {
      errors.push('card.control_kpi must name a declared KPI');
    }
    card = { ...(controlKpi ? { controlKpi } : {}), name: str(c.name) || id, role: str(c.role), temperament: str(c.temperament), values: strs(c.values), subject: str(c.subject), actions,
      wakeEvents: strs(c.wake_events), voiceRole: str(c.voice_role) || 'coordinator', fallbackSeat };
  }

  // ── body (graph-runner v2 nodes · edges) ──
  const b = isObj(j.body) ? j.body : {};
  const nodes: AgentNode[] = []; const edges: AgentEdge[] = [];
  const kindOk = (k: string) => (env.nodeKindOk ? env.nodeKindOk(k) : nodeKind(k) !== null);
  const usedKinds = new Set<string>();
  (Array.isArray(b.nodes) ? b.nodes : []).forEach((raw, i) => {
    const n = isObj(raw) ? raw : {}; const at = `body.nodes[${i}]`;
    const nid = str(n.node_id); const kind = str(n.kind); const optional = n.optional === true;
    if (!nid) { errors.push(`${at}.node_id is required`); return; }
    if (nodes.some(x => x.node_id === nid)) errors.push(`${at}: duplicate node_id ${nid}`);
    // The supervisor tick executor cannot execute graph-runner subgraphs yet. A custom
    // nodeKindOk must not turn a subgraph into graphOf's no-op gate fallback.
    if (kind === 'subgraph') errors.push(`${at}: subgraph calls are not supported by the supervisor tick executor`);
    else if (!kindOk(kind)) errors.push(`${at}: unknown node kind ${kind || '—'} (this install: ${EXECUTOR_TAG})`);
    else if (nodeKind(kind)?.status === 'hook' && !optional) errors.push(`${at}: ${kind} is a v3 hook kind — mark it optional: true (${EXECUTOR_TAG} runs hooks as fail-open slots around the body)`);
    usedKinds.add(kind);
    nodes.push({
      node_id: nid,
      kind,
      optional,
      ...(typeof n.max_visits === 'number' ? { max_visits: n.max_visits } : {}),
      ...(typeof n.canary_kind === 'string' ? { canaryKind: n.canary_kind } : {}),
      ...(typeof n.attribution === 'string' ? { attribution: n.attribution } : {}),
      ...(n.target_selection !== undefined ? { targetSelection: n.target_selection } : {}),
    });
  });
  const ids = new Set(nodes.map(n => n.node_id));
  const entry = str(b.entry_node); const terminal = strs(b.terminal_nodes);
  if (!ids.has(entry)) errors.push(`body.entry_node ${entry || '—'} is not a node`);
  if (!terminal.length) errors.push('body.terminal_nodes is required (done-when)');
  for (const t of terminal) if (!ids.has(t)) errors.push(`body.terminal_nodes: ${t} is not a node`);
  (Array.isArray(b.edges) ? b.edges : []).forEach((raw, i) => {
    const e = isObj(raw) ? raw : {}; const at = `body.edges[${i}]`;
    const from = str(e.from); const map: Record<string, string> = {};
    if (!ids.has(from)) errors.push(`${at}.from ${from || '—'} is not a node`);
    if (isObj(e.map)) for (const [k, v] of Object.entries(e.map)) { if (!ids.has(str(v))) errors.push(`${at}.map.${k} → ${String(v)} is not a node`); map[k] = str(v); }
    edges.push({ from, on: str(e.on) || 'outcome', map });
  });
  for (const n of nodes) if (!terminal.includes(n.node_id) && !n.optional && !edges.some(e => e.from === n.node_id)) errors.push(`body: node ${n.node_id} has no outgoing edge`);

  // ── subs: a full sub-loop agent (GUARDIAN-SUBS · 대표 11-27 «① 본다 ② 정상화») = duty · rights · policies · KPI · cadence ·
  //    detectors {normal · normalize ladder (the sub's own actions) · escalate (to · SLA) · out_of_policy · by}. The short
  //    form {id · node · knowhow} stays valid (land-steward). Lint rule: every detector declares a normalize ladder or an
  //    escalation path — a detector that only «sees» is refused (DETECT-TO-ACTION).
  const ESC_TO_RE = /^(owner|l0|[A-Z][A-Z0-9_-]{0,63})$/u;
  const subFull = (s: Record<string, unknown>, at: string): Omit<Partial<AgentSub>, 'id' | 'node' | 'knowhow'> => {
    const rich = ['name', 'duty', 'absorbs', 'actions', 'policies', 'kpi', 'every_min', 'ttl_min', 'events', 'detectors', 'kpi_rollup', 'peer_watch', 'kind', 'resource_check', 'state_converge', 'fire', 'resource'].some(k => s[k] !== undefined);
    if (!rich) return {};
    const duty = str(s.duty);
    if (!duty) errors.push(`${at}.duty is required (what this sub is responsible for)`);
    const subActions = strs(s.actions);
    if (!subActions.length) errors.push(`${at}.actions needs at least one right (what this sub may do)`);
    for (const a of subActions) if (!ID_RE.test(a)) errors.push(`${at}.actions: ${a} is not an action id`);
    const pols = strs(s.policies);
    for (const p of pols) { if (!Object.hasOwn(policies, p)) errors.push(`${at}.policies names ${p} — not under policies:`); else used.add(p); }
    let kpi: AgentSub['kpi'] = null;
    if (isObj(s.kpi)) {
      const k = s.kpi; const text = str(k.text); const kn = str(k.name);
      if (!text) errors.push(`${at}.kpi.text is required`);
      const dir = k.at_least !== undefined ? 'at_least' as const : k.at_most !== undefined ? 'at_most' as const : null;
      const r = dir ? resolve(k[dir], `${at}.kpi.${dir}`) : null;
      if (kn && !/^[a-z][a-z0-9_]*$/u.test(kn)) errors.push(`${at}.kpi.name ${kn} is not a KPI name`);
      kpi = { text, name: kn || null, dir, target: r?.n ?? null, unit: str(k.unit) };
    } else errors.push(`${at}.kpi {text · name · at_most|at_least} is required (the L0 is responsible for it)`);
    const every = s.every_min === undefined || s.every_min === null ? null : resolve(s.every_min, `${at}.every_min`);
    const ttl = s.ttl_min === undefined ? null : resolve(s.ttl_min, `${at}.ttl_min`);
    if (!ttl) errors.push(`${at}.ttl_min ($policies.<name>) is required — a spawn line without a TTL is never reaped`);
    const events = strs(s.events);
    for (const e of events) if (!ID_RE.test(e)) errors.push(`${at}.events: ${e} is not an event slug`);
    const detectors: AgentSubDetector[] = [];
    (Array.isArray(s.detectors) ? s.detectors : []).forEach((rawD, di) => {
      const d = isObj(rawD) ? rawD : {}; const dat = `${at}.detectors[${di}]`;
      const did = str(d.id);
      if (!ID_RE.test(did)) { errors.push(`${dat}.id is required (${ID_RE})`); return; }
      if (detectors.some(x => x.id === did)) errors.push(`${dat}: duplicate detector ${did}`);
      const normal = str(d.normal);
      if (!normal) errors.push(`${dat} ${did}: normal is required (the state the detector looks for)`);
      const ladder = strs(d.normalize);
      for (const a of ladder) if (!subActions.includes(a)) errors.push(`${dat} ${did}: normalize step ${a} is not one of this sub's actions (${subActions.join(', ') || '—'})`);
      const by = str(d.by) || null;
      if (by && !ID_RE.test(by)) errors.push(`${dat} ${did}: by ${by} is not an agent / trigger id`);
      let escalate: AgentSubDetector['escalate'] = null;
      const esc = isObj(d.escalate) ? d.escalate : null;
      if (esc) {
        const to = str(esc.to);
        if (!ESC_TO_RE.test(to)) errors.push(`${dat} ${did}: escalate.to must be owner | l0 | a seat id (got ${to || '—'})`);
        const sla = esc.sla_min === undefined ? null : resolve(esc.sla_min, `${dat}.escalate.sla_min`);
        // the executor of a delegated detector (`by:`) owns its SLA in its own agent.yaml — only the guardian's own need one here
        if (!sla && !by) errors.push(`${dat} ${did}: escalate.sla_min ($policies.<name>) is required — «not normal after the SLA» must escalate`);
        escalate = { to, slaMin: sla?.n ?? null };
      }
      const outOfPolicy = str(d.out_of_policy) || null;
      if (!ladder.length && !escalate) errors.push(`${dat} ${did}: declares neither a normalize ladder nor an escalation — a detector that only sees is refused (DETECT-TO-ACTION)`);
      if (outOfPolicy && !escalate) errors.push(`${dat} ${did}: out_of_policy needs escalate (who decides what the agent may not)`);
      detectors.push({ id: did, normal, normalize: ladder, outOfPolicy, escalate, by });
    });
    if (!detectors.length) errors.push(`${at}.detectors needs at least one detector (what this sub looks at)`);
    if (s.peer_watch !== undefined) errors.push(`${at}.peer_watch is gone (LOOP-AGENTS-AS-PLUGINS P1) — a silent peer is the trigger registry's (goal deadline → retry → owner card) · a KPI read is kpi_rollup:`);
    const pw = s.kpi_rollup === undefined ? null : parseKpiRollup(s.kpi_rollup, (v, a) => resolve(v, a)?.n ?? null, `${at}.kpi_rollup`);
    if (pw) errors.push(...pw.errors);
    // CODE-BODY-TO-KIND: `kind:` names the shared sub kind · its params are the block named after it (kpi_rollup · resource_check)
    const kind = str(s.kind) || null;
    if (kind && !Object.hasOwn(SUB_KINDS, kind)) errors.push(`${at}.kind ${kind} is not a sub kind of this install (${Object.keys(SUB_KINDS).join(' · ')})`);
    if (kind) usedKinds.add(kind);
    for (const [k, block] of Object.entries(SUB_KINDS)) if (s[block] !== undefined && kind !== k) errors.push(`${at}.${block} needs kind: ${k}`);
    if (kind && Object.hasOwn(SUB_KINDS, kind) && s[SUB_KINDS[kind]!] === undefined) errors.push(`${at}: kind ${kind} needs its ${SUB_KINDS[kind]} block`);
    const rc = s.resource_check === undefined ? null
      : parseResourceCheck(s.resource_check, (v, a) => resolve(v, a)?.n ?? null, { actions: subActions, detectors: detectors.map(d => d.id) }, `${at}.resource_check`);
    if (rc) errors.push(...rc.errors);
    const sc = s.state_converge === undefined ? null
      : parseStateConverge(s.state_converge, dir, (v, a) => resolve(v, a)?.n ?? null, { actions: subActions, detectors: detectors.map(d => d.id) }, `${at}.state_converge`);
    if (sc) errors.push(...sc.errors);
    const fi = s.fire === undefined ? null
      : parseFireSpec(s.fire, (v, a) => resolve(v, a)?.n ?? null, `${at}.fire`);
    if (fi) errors.push(...fi.errors);
    for (const a of Object.values(fi?.spec?.actions ?? {})) if (!subActions.includes(a.id)) errors.push(`${at}.fire.actions.${a.id} is not one of this sub's actions`);
    const resource = s.resource === undefined ? 'local' : str(s.resource);
    if (resource !== 'hosts' && resource !== 'local') errors.push(`${at}.resource must be hosts | local`);
    return { name: str(s.name) || null, duty, absorbs: strs(s.absorbs), actions: subActions, policies: pols, kpi,
      everyMin: every?.n ?? null, ttlMin: ttl?.n ?? null, events, detectors, kpiRollup: pw?.spec ?? null,
      kind, resourceCheck: rc?.spec ?? null, stateConverge: sc?.spec ?? null, fire: fi?.spec ?? null, resource: resource === 'hosts' ? 'hosts' : 'local' };
  };
  const subs = (Array.isArray(j.subs) ? j.subs : []).flatMap((raw, i) => {
    const s = isObj(raw) ? raw : {}; const sid = str(s.id); const node = str(s.node);
    if (!ID_RE.test(sid)) { errors.push(`subs[${i}].id is required`); return []; }
    if (node && !ids.has(node)) errors.push(`subs[${i}] ${sid}: node ${node} is not a body node`);
    const kh = str(s.knowhow);
    if (kh) readRef(dir, kh, `subs[${i}].knowhow`, errors);
    return [{ id: sid, node, knowhow: kh || null, ...subFull(s, `subs[${i}] ${sid}`) }];
  });
  for (const [i, s] of subs.entries()) if (subs.findIndex(x => x.id === s.id) !== i) errors.push(`subs[${i}]: duplicate sub ${s.id}`);

  // requires.node_kinds ⇔ kinds used (an undeclared kind is a package that lies about its requirements)
  for (const k of usedKinds) if (k && !reqKinds.has(k)) errors.push(`node kind ${k} is used but not declared in manifest.requires.node_kinds`);
  for (const k of reqKinds) if (!kindOk(k)) errors.push(`requires node kind ${k} — not available on this install (${EXECUTOR_TAG})`);
  for (const k of usedKinds) {
    const def = nodeKind(k);
    for (const kn of def?.needsKpis ?? []) if (!kpis.some(x => x.name === kn)) errors.push(`node kind ${k} needs KPI ${kn}`);
    for (const pn of def?.needsPolicies ?? []) if (!Object.hasOwn(policies, pn)) errors.push(`node kind ${k} needs policy ${pn}`);
  }

  // ── actions (v3 plan node · LOOP-AGENT-V3-SMART): id · channel · target · serves KPIs · cost = $policies ref · one default ──
  const CHANNELS = ['mail', 'channel', 'self', 'none'] as const; const TARGETS = ['receiver', 'l0', 'self', 'none'] as const;
  const actions: SmartAction[] = [];
  (Array.isArray(j.actions) ? j.actions : []).forEach((raw, i) => {
    const a = isObj(raw) ? raw : {}; const at = `actions[${i}]`;
    const aid = str(a.id);
    if (!ID_RE.test(aid)) { errors.push(`${at}.id is required (${ID_RE})`); return; }
    if (actions.some(x => x.id === aid)) errors.push(`${at}: duplicate action ${aid}`);
    const channel = str(a.channel) as SmartAction['channel']; const target = (str(a.target) || 'receiver') as SmartAction['target'];
    if (!(CHANNELS as readonly string[]).includes(channel)) errors.push(`${at}.channel must be ${CHANNELS.join('|')}`);
    if (!(TARGETS as readonly string[]).includes(target)) errors.push(`${at}.target must be ${TARGETS.join('|')}`);
    const serves = strs(a.serves);
    for (const k of serves) if (!kpis.some(x => x.name === k)) errors.push(`${at}.serves names KPI ${k} — not under kpis:`);
    const cost = a.cost === undefined ? null : resolve(a.cost, `${at}.cost`);
    if (a.cost === undefined) errors.push(`${at}.cost is required ($policies.<name>)`);
    const fallback = str(a.fallback);
    if (card && !card.actions.includes(aid)) errors.push(`${at}: ${aid} is not a card right (card.actions) — the shell cannot run it`);
    const node = str(a.node);
    if (node && !nodes.some(x => x.node_id === node)) errors.push(`${at}.node names ${node} — not a body node`);
    else if (node) {
      const { PICK_AWARE_KINDS } = require('./pick-aware.js') as typeof import('./pick-aware.js');
      const kind = nodes.find(x => x.node_id === node)!.kind;
      if (!PICK_AWARE_KINDS.includes(kind)) errors.push(`${at}.node ${node} is kind ${kind} — its runner does not take brain picks (pick-aware: ${PICK_AWARE_KINDS.join(' · ')})`);
    }
    // one node = one action: a node reports one `acted`, so two actions on it could not be told apart (ELAN-BRAIN-RESULT-WIRING r1)
    if (node && actions.some(x => x.node === node)) errors.push(`${at}.node ${node} already runs ${actions.find(x => x.node === node)!.id} — one action per node`);
    actions.push({ id: aid, channel, target, serves, cost: cost?.n ?? 0, isDefault: a.default === true, ...(fallback ? { fallback } : {}), ...(node ? { node } : {}) });
  });
  // Rights and plan rows alone cannot take a pick. Resolve only the installed body's
  // handlers, validated node bindings, graph receipts and concrete sub-loop operations.
  if (elan?.contract) {
    const kind = nodes.find(n => n.node_id === entry)?.kind ?? '';
    const reachable = new Set<string>();
    if (ids.has(entry)) {
      const queue = [entry];
      reachable.add(entry);
      while (queue.length) {
        const cur = queue.shift()!;
        for (const e of edges) {
          if (e.from !== cur) continue;
          for (const next of Object.values(e.map)) {
            if (ids.has(next) && !reachable.has(next)) {
              reachable.add(next);
              queue.push(next);
            }
          }
        }
      }
    }
    const available = new Set(Object.keys(elan.contract.graphOrgans ?? {}));
    for (const action of registeredBodyActions(id, kind)) {
      if (card?.actions.includes(action)) available.add(action);
    }
    for (const action of actions) if (action.node && reachable.has(action.node)) available.add(action.id);
    for (const sub of subs) {
      if (sub.stateConverge) available.add(sub.stateConverge.action);
      for (const check of sub.resourceCheck?.checks ?? []) {
        if (check.act) available.add(check.act.action);
        if (check.acted) available.add(check.acted.action);
      }
    }
    const { organs } = elan.contract;
    for (const action of bodylessOrgans(organs, available)) {
      const kpis = Object.keys(organs).filter(kpi => organs[kpi]!.includes(action));
      errors.push(`${BODYLESS_LINT}: ${id}.${action} in elan.contract.organs has no registered body (KPIs: ${kpis.join(', ')})`);
    }
  }
  // LOOP-AGENT-V3-SMART-2: `fallback:` = what the plan runs instead once a lesson / knowhow line says this action keeps failing
  for (const a of actions) if (a.fallback !== undefined) {
    if (a.fallback === a.id) errors.push(`actions ${a.id}: fallback must be another action`);
    else if (!actions.some(x => x.id === a.fallback)) errors.push(`actions ${a.id}: fallback ${a.fallback} is not a declared action`);
    else if (card && !card.actions.includes(a.fallback)) errors.push(`actions ${a.id}: fallback ${a.fallback} is not a card right (card.actions)`);
  }
  // GUARDIAN-SUBS: a sub's rights are agent actions (the plan and the journal speak the same ids)
  if (actions.length) for (const s of subs) for (const a of s.actions ?? []) if (!actions.some(x => x.id === a)) errors.push(`subs ${s.id}: action ${a} is not declared under actions:`);
  if (nodes.some(n => n.kind === 'plan')) {
    if (!actions.length) errors.push('plan node needs actions: (what the plan may choose)');
    else if (actions.filter(a => a.isDefault).length !== 1) errors.push('actions: exactly one action must be default: true (the plan\'s prior)');
  } else if (actions.length) warnings.push('actions: declared but no plan node — the default action always runs');

  // ── bus (CONTEXT-BUS-FEDERATION ③ · kit/bus-post): notices only — a request / ✋ is never a bus notice ──
  let bus: { notices: string[] } | null = null;
  if (j.bus !== undefined) {
    const bb = isObj(j.bus) ? j.bus : {};
    const notices = strs(bb.notices);
    const NOTICE_KINDS = ['info', 'status'];
    for (const k of notices) if (!NOTICE_KINDS.includes(k)) errors.push(`bus.notices: ${k} is not a notice kind (${NOTICE_KINDS.join('|')}) — requests and ✋ stay mail`);
    if (!notices.length) errors.push('bus.notices needs at least one mail kind (info | status)');
    if (!nodes.some(n => n.kind === 'bus-post')) errors.push('bus: declared but no bus-post node in body — add { kind: bus-post, optional: true }');
    bus = { notices };
  }

  // Legacy agent.yaml used authority for the execution safeguards. Keep that shape readable.
  const authorityProfile = isOrgAuthority(j.authority) ? j.authority : undefined;
  const legacyAuthority = isObj(j.authority) ? j.authority : undefined;
  if (j.authority !== undefined && !authorityProfile && !legacyAuthority) errors.push('authority must be coordinator, super, supervisor or hand');
  if (legacyAuthority && j.execution_authority !== undefined) errors.push('execution_authority conflicts with the legacy authority mapping');
  let authority: AgentAuthority | null = null;
  const execution = j.execution_authority !== undefined ? j.execution_authority : legacyAuthority;
  if (execution !== undefined) {
    const field = legacyAuthority ? 'authority' : 'execution_authority';
    const au = isObj(execution) ? execution : {};
    const executes = strs(au.executes); const limits = strs(au.limits);
    const undoRaw = isObj(au.undo) ? au.undo : {};
    const undo: Record<string, string> = Object.fromEntries(Object.entries(undoRaw).map(([k, x]) => [k, str(x)]));
    const declared = (a: string) => actions.some(x => x.id === a) || !!card?.actions.includes(a) || nodes.some(n => nodeKind(n.kind)?.acts?.includes(a));
    if (!executes.length) errors.push(`${field}.executes needs at least one action it runs itself`);
    // `observe-only` = the act writes only receipts in the test universe / evidence (nothing to reverse)
    for (const a of executes) {
      if (!declared(a)) errors.push(`${field}.executes: ${a} is not a declared action (actions: / card.actions)`);
      if (!undo[a]) errors.push(`${field}.undo: ${a} needs its reverse action (every executed act is reversible)`);
      else if (undo[a] !== 'observe-only' && !declared(undo[a]!)) errors.push(`${field}.undo: ${a} → ${undo[a]} is not a declared action (or observe-only)`);
    }
    if (!limits.length) errors.push(`${field}.limits needs at least one policy that bounds the acts (cap · TTL · grace)`);
    for (const l of limits) { used.add(l); if (!Object.hasOwn(policies, l)) errors.push(`${field}.limits: ${l} is not under policies:`); }
    if (au.respect_hold !== undefined && typeof au.respect_hold !== 'boolean') errors.push(`${field}.respect_hold must be true or false`);
    authority = { executes, undo, limits, respectHold: au.respect_hold !== false };
  }

  const scale = parseAgentScale(j.scale, resolve, errors);

  // ── shadow_agreement (SHADOW-AGREEMENT-OBSERVE): target_seat · categories · canonical sources · thresholds ──
  let shadowAgreement: AgentShadowAgreementSpec | null = null;
  if (j.shadow_agreement !== undefined) {
    const sa = isObj(j.shadow_agreement) ? j.shadow_agreement : null;
    if (!sa) {
      errors.push('shadow_agreement: must be a mapping { target_seat, in_scope_categories, sources, min_samples, agreement_min_pct, window_h, max_per_tick }');
    } else {
      const targetSeat = str(sa.target_seat).toUpperCase();
      if (!targetSeat || !SEAT_RE.test(targetSeat)) errors.push(`shadow_agreement.target_seat must be a seat id (got ${targetSeat || '—'})`);
      const inScopeCategories = strs(sa.in_scope_categories);
      if (!inScopeCategories.length) errors.push('shadow_agreement.in_scope_categories needs at least one category');
      const outOfScopeOwners: Record<string, string> = {};
      if (sa.out_of_scope_owners !== undefined) {
        if (!isObj(sa.out_of_scope_owners)) errors.push('shadow_agreement.out_of_scope_owners must be a mapping { category: SEAT }');
        else for (const [k, v] of Object.entries(sa.out_of_scope_owners)) {
          const owner = str(v).toUpperCase();
          if (!k.trim() || !SEAT_RE.test(owner)) errors.push(`shadow_agreement.out_of_scope_owners.${k} must be a seat id`);
          else outOfScopeOwners[k.trim()] = owner;
        }
      }
      const sources: ShadowAgreementSourceSpec[] = [];
      if (!Array.isArray(sa.sources) || !sa.sources.length) {
        errors.push('shadow_agreement.sources needs at least one canonical source');
      } else {
        sa.sources.forEach((rawSrc, si) => {
          const s = isObj(rawSrc) ? rawSrc : {};
          const sk = str(s.kind);
          const sc = str(s.category);
          if (!(SHADOW_AGREEMENT_SOURCE_KINDS as readonly string[]).includes(sk)) {
            errors.push(`shadow_agreement.sources[${si}].kind must be one of ${SHADOW_AGREEMENT_SOURCE_KINDS.join('|')} (got ${sk || '—'})`);
          }
          if (!sc) errors.push(`shadow_agreement.sources[${si}].category is required`);
          else if (inScopeCategories.length && !inScopeCategories.includes(sc)) {
            errors.push(`shadow_agreement.sources[${si}].category ${sc} is not in in_scope_categories`);
          }
          if ((SHADOW_AGREEMENT_SOURCE_KINDS as readonly string[]).includes(sk) && sc) {
            sources.push({ kind: sk as ShadowAgreementSourceKind, category: sc });
          }
        });
      }
      const minSamples = resolve(sa.min_samples, 'shadow_agreement.min_samples');
      const agreementMinPct = resolve(sa.agreement_min_pct, 'shadow_agreement.agreement_min_pct');
      const windowH = resolve(sa.window_h, 'shadow_agreement.window_h');
      const maxPerTick = resolve(sa.max_per_tick, 'shadow_agreement.max_per_tick');
      const minModelIntervalMin = resolve(sa.min_model_interval_min, 'shadow_agreement.min_model_interval_min');
      if (!minSamples || !Number.isInteger(minSamples.n) || minSamples.n < 1) errors.push('shadow_agreement.min_samples must be an integer >= 1');
      if (!agreementMinPct || !(agreementMinPct.n > 0 && agreementMinPct.n <= 100)) errors.push('shadow_agreement.agreement_min_pct must be in (0, 100]');
      if (!windowH || !(windowH.n > 0)) errors.push('shadow_agreement.window_h must be a positive number');
      if (!maxPerTick || !Number.isInteger(maxPerTick.n) || maxPerTick.n < 1) errors.push('shadow_agreement.max_per_tick must be an integer >= 1');
      if (!minModelIntervalMin || !Number.isInteger(minModelIntervalMin.n) || minModelIntervalMin.n < 1) errors.push('shadow_agreement.min_model_interval_min must be an integer >= 1');
      if (targetSeat && SEAT_RE.test(targetSeat) && inScopeCategories.length && sources.length
        && minSamples && Number.isInteger(minSamples.n) && minSamples.n >= 1
        && agreementMinPct && agreementMinPct.n > 0 && agreementMinPct.n <= 100
        && windowH && windowH.n > 0
        && maxPerTick && Number.isInteger(maxPerTick.n) && maxPerTick.n >= 1
        && minModelIntervalMin && Number.isInteger(minModelIntervalMin.n) && minModelIntervalMin.n >= 1) {
        shadowAgreement = {
          targetSeat,
          inScopeCategories,
          outOfScopeOwners,
          sources,
          minSamples: minSamples.n,
          agreementMinPct: agreementMinPct.n,
          windowH: windowH.n,
          maxPerTick: maxPerTick.n,
          minModelIntervalMin: minModelIntervalMin.n,
        };
      }
    }
  }
  if (nodes.some(n => n.kind === 'shadow-agreement.observe') && !shadowAgreement) {
    errors.push('node kind shadow-agreement.observe requires a valid shadow_agreement: block');
  }

  // ── voice · memory · budget · levels ──
  const v = isObj(j.voice) ? j.voice : {};
  const ble = v.breach_line_every_min === undefined ? null : resolve(v.breach_line_every_min, 'voice.breach_line_every_min');
  const voice = { channel: str(v.channel) || `loop:${id}`, speakOn: strs(v.speak_on), breachLineEveryMin: ble?.n ?? null, mail: str(v.mail) || 'l0-only',
    terminalOwner: v.terminal_owner === true, perHourMax: typeof v.per_hour_max === 'number' ? v.per_hour_max : 0,
    ...(str(v.line) ? { line: str(v.line) } : {}), ...(str(v.l0_card) ? { l0Card: str(v.l0_card) } : {}), ...(str(v.model) ? { model: str(v.model) } : {}),
    timeoutS: Math.max(0, Math.floor(typeof v.timeout_s === 'number' ? v.timeout_s : 0)),
    ...(isObj(v.door) ? { door: { to: str(v.door.to), firstClass: strs(v.door.first_class) } } : {}) };
  if (voice.door && !/^[A-Z][A-Z0-9_-]{0,63}$/u.test(voice.door.to)) errors.push('voice.door.to must be a seat address (the door seat, e.g. COS)');
  if (voice.door && !voice.door.firstClass.length) errors.push('voice.door.first_class needs at least one key prefix (the lines that still go to the L0 at once)');
  // CODE-BODY-TO-KIND: the kpi-voice kind speaks only what the YAML says — every KPI needs from · key · breach, the voice a line
  if (nodes.some(n => n.kind === 'kpi-voice')) {
    for (const k of kpis) if (!k.from || !k.key || !k.breach) errors.push(`kpis ${k.name}: the kpi-voice node needs from · key · breach (the breach line template)`);
    for (const k of kpis) if (k.fromFile || k.fromWhere) errors.push(`kpis ${k.name}: the kpi-voice node reads its own metrics — from must be a dotted path (no file · where)`);
    if (new Set(kpis.map(k => k.key)).size !== kpis.length) errors.push('kpis: duplicate breach key (kpi-voice keeps one cursor per key)');
    if (!voice.line) errors.push('voice.line is required by the kpi-voice node (the channel line template · {breach} {time})');
    if (actions.some(a => a.target === 'l0' && a.channel === 'mail') && !voice.l0Card) errors.push('voice.l0_card is required by the kpi-voice node when an action mails the L0');
  }
  const mem = isObj(j.memory) ? j.memory : {};
  if (!str(ident.soul)) errors.push('identity.soul (soul.md in the agent dir) is required — an agent without a soul card is a script');
  const soulText = readRef(dir, str(ident.soul), 'identity.soul', errors);
  // ── soul block (LOOP-AGENT-V3-SMART-2 «영혼» · required): purpose · values · do_not · voice · serves ──
  const sb = isObj(j.soul) ? j.soul : null;
  const soul: AgentSoul = { purpose: str(sb?.purpose), values: strs(sb?.values), doNot: strs(sb?.do_not), voice: str(sb?.voice), serves: strs(sb?.serves) };
  if (!sb) errors.push('soul: block is required (purpose · values · do_not · voice · serves) — plan and voice load it');
  else {
    if (!soul.purpose) errors.push('soul.purpose is required (why this agent exists)');
    if (!soul.values.length) errors.push('soul.values needs at least one value');
    if (!soul.doNot.length) errors.push('soul.do_not needs at least one thing it never does');
    if (!soul.voice) errors.push('soul.voice is required (how it speaks)');
    if (!soul.serves.length) errors.push('soul.serves needs at least one seat / duty it serves');
  }
  const knowhowText = readRef(dir, str(mem.knowhow), 'memory.knowhow', errors);
  // ── memory v3.4 (LOOP-AGENT-MEMORY): subscribe_roles · lesson_to_policy_after · effect_window ──
  let memoryConfig: AgentMemoryConfig | null = null;
  if (
    mem.subscribe_roles !== undefined ||
    mem.lesson_to_policy_after !== undefined ||
    mem.effect_window !== undefined
  ) {
    const rolesRaw = mem.subscribe_roles;
    const subscribeRoles =
      rolesRaw === undefined
        ? []
        : Array.isArray(rolesRaw) && rolesRaw.every((x) => typeof x === 'string' && x.trim())
          ? (rolesRaw as string[]).map((x) => x.trim())
          : (errors.push('memory.subscribe_roles must be a list of non-empty role names'), []);
    const ltp =
      mem.lesson_to_policy_after === undefined
        ? { n: 3 } // 출처: src/loop-agent/memory.ts (PATTERN_REPEAT)
        : resolve(mem.lesson_to_policy_after, 'memory.lesson_to_policy_after');
    const ew =
      mem.effect_window === undefined
        ? { n: 20 } // 출처: LOOP-AGENT-MEMORY v3.4 default sliding window
        : resolve(mem.effect_window, 'memory.effect_window');
    if (!ltp || !Number.isInteger(ltp.n) || ltp.n < 1) {
      errors.push('memory.lesson_to_policy_after must be a positive integer or $policies.<name>');
    }
    if (!ew || !Number.isInteger(ew.n) || ew.n < 1) {
      errors.push('memory.effect_window must be a positive integer or $policies.<name>');
    }
    if (ltp && Number.isInteger(ltp.n) && ltp.n >= 1 && ew && Number.isInteger(ew.n) && ew.n >= 1) {
      memoryConfig = {
        subscribeRoles,
        lessonToPolicyAfter: ltp.n,
        effectWindow: ew.n,
      };
    }
  }
  const bud = isObj(j.budget) ? j.budget : {};
  const lv = isObj(j.levels) ? j.levels : {};
  const levelValues = strs(lv.values).length ? strs(lv.values) : ['live', 'shadow', 'off'];
  const start = str(lv.start) || levelValues[0]!;
  if (!levelValues.includes(start)) errors.push(`levels.start ${start} is not one of ${levelValues.join('|')}`);
  for (const node of nodes) {
    const def = nodeKind(node.kind);
    for (const policy of def?.needsPolicies ?? []) used.add(policy);
    for (const policy of def?.optionalPolicies ?? []) used.add(policy);
    // delegate-recovery.ts reads target_selection.recovery.stale_policy by policy name
    const stalePolicy = isObj(node.targetSelection) && isObj(node.targetSelection.recovery) ? str(node.targetSelection.recovery.stale_policy) : '';
    if (stalePolicy) used.add(stalePolicy);
  }
  for (const p of Object.keys(policies)) if (!used.has(p)) warnings.push(`policies.${p} is never referenced`);

  // ── portability: nothing install-specific anywhere in the package ──
  const all: Array<{ at: string; s: string }> = []; walkStrings(j, '', all);
  for (const { at, s } of all) { const why = nonPortable(s); if (why) errors.push(`${at}: «${s.slice(0, 60)}» is not portable (${why}) — use an org duty / fact / {stateRoot}-style template`); }

  // ── supervises (LOOP-AGENT-DEMOTE · D18): the graphs this supervisor owns — the graph points back with supervisors: ──
  const supervises: AgentSupervises[] = [];
  if (j.supervises !== undefined) {
    if (!Array.isArray(j.supervises)) errors.push('supervises: must be a list of { graph, kpis?, file? }');
    else for (const [i, raw] of j.supervises.entries()) {
      const r = isObj(raw) ? raw : {};
      const graph = str(r.graph); const file = str(r.file) || null; const ks = strs(r.kpis);
      if (!ID_RE.test(graph)) { errors.push(`supervises[${i}].graph must be a graph id`); continue; }
      if (file && (isAbsolute(file) || normalize(file).startsWith('..'))) { errors.push(`supervises[${i}].file must be relative to graphs/`); continue; }
      // kpis may be empty: a detector graph whose outcome is this supervisor's own KPI (KPI-OWNERS · the graph is owned, not measured)
      if (supervises.some(s => s.graph === graph)) errors.push(`supervises: ${graph} twice`);
      supervises.push({ graph, file, kpis: ks });
      if (env.triggersDir) {
        const gf = file ? join(env.triggersDir, '..', file) : join(env.triggersDir, `${graph}.yaml`);
        if (!existsSync(gf)) { warnings.push(`supervises ${graph}: no ${file ?? `triggers/${graph}.yaml`} on this install`); continue; }
        try {
          const g = shown(gf) as { graph_id?: unknown; supervisors?: unknown } | null;
          const major = Number((version.split('.')[0] ?? '0')) || 1;
          const want = `loop:${id}@${major}`;
          const refs = Array.isArray(g?.supervisors) ? g!.supervisors.filter(isObj) : [];
          if (g?.graph_id !== graph) errors.push(`supervises ${graph}: that file's graph_id is ${String(g?.graph_id)}`);
          else if (!refs.some(x => x.ref === want)) errors.push(`supervises ${graph}: its supervisors: does not name ${want} (D18 — the graph points at its supervisor)`);
        } catch (e) { errors.push(`supervises ${graph}: graph unreadable — ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
  }

  let workers: WorkersTarget | undefined;
  if (j.workers !== undefined) {
    try { workers = parseWorkersTarget(j.workers); }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
  }
  const ok = errors.length === 0;
  const compiled: CompiledAgent | null = ok && wake ? {
    ...(workers ? { workers } : {}),
    id, address, name: name || id, version, description: str(man.description), rank: str(ident.rank), brain: typeof brain === 'string' ? brain : null, supervisor, space, goal: str(j.goal),
    policies, kpis, doneWhen: strs(j.done_when), neverAuto: strs(j.never_auto), wake,
    body: { entry, terminal, nodes, edges }, voice, subs, budget: { llmTurnsPerHour: typeof bud.llm_turns_per_hour === 'number' ? bud.llm_turns_per_hour : 0 },
    levels: { start, values: levelValues }, actions, soulText, soul, knowhowText, card, bus, ...(authorityProfile ? { authorityProfile } : {}), authority, supervises, scale, shadowAgreement,
    ...(mode === 'task' ? { mode, task, domainPackText, workflowText } : {}),
    ...(memoryConfig ? { memory: memoryConfig } : {}),
    ...(elan ? { elan } : {}),
    ...(v2Parsed.spec ? { v2: v2Parsed.spec } : {}),
    grade: j.grade === 'super' ? 'super' as const : 'observer' as const,
  } : null;
  return { ok: ok && !!compiled, id: id || null, errors, warnings, compiled, ...(rightsProfile ? { rightsProfile } : {}) };
}

/** Lint `<dir>/agent.yaml`. A missing file is not an error here (the agent has no YAML definition yet) — `ok: false, errors: []`. */
export function lintAgentDir(dir: string, env: LintEnv = {}): LintResult & { present: boolean } {
  const p = join(dir, AGENT_FILE);
  if (!existsSync(p)) return { ok: false, id: null, errors: [], warnings: [], compiled: null, present: false };
  let text: string;
  try { text = readFileSync(p, 'utf8'); } catch (e) { return { ok: false, id: null, errors: [`unreadable ${AGENT_FILE} — ${e instanceof Error ? e.message : String(e)}`], warnings: [], compiled: null, present: true }; }
  const shipped = { ...lintAgentYaml(text, dir, env), present: true };
  // AGENT-POLICY-OVERLAY: shipped ⊕ live overlay, linted as one; a broken overlay is ignored (warning), never half-applied.
  if (env.overlayPath === false || !shipped.ok) return shipped;
  let ovPath: string;
  try { ovPath = env.overlayPath ?? liveOverlayPathFor(dir); } catch { return shipped; }
  const ov = readAgentOverlay(ovPath);
  if (!ov.present) return shipped;
  const ignored = (why: string) => ({ ...shipped, warnings: [...shipped.warnings, `overlay ignored (${ovPath}): ${why}`] });
  if (ov.errors.length) return ignored(ov.errors.slice(0, 3).join(' · '));
  const merged = mergeOverlayText(text, ov.policies);
  if (merged.errors.length) return ignored(merged.errors.slice(0, 3).join(' · '));
  const r = lintAgentYaml(merged.text, dir, env);
  if (!r.ok) return ignored(`merged agent.yaml refused — ${r.errors.slice(0, 2).join(' · ')}`);
  return { ...r, present: true, ...(merged.keys.length ? { overlay: { path: ovPath, keys: merged.keys } } : {}) };
}

export const kpiOf = (c: CompiledAgent, name: string): AgentKpi | null => c.kpis.find(k => k.name === name) ?? null;

/** Seat that holds the agent's L0 now (duty through the org map · fallback when the YAML is too broken to say).
 *  `self` = the agent's own address: SELF-ESCALATION-GUARD — an L0 that is the agent itself (a duty it holds · `liaison: up`)
 *  goes one step up the liaison map instead (kit/liaison liveEscalationTarget · #292299 TRAIN-MANAGER → TRAIN-MANAGER). */
export function supervisorSeat(sup: CompiledAgent['supervisor'] | null, fallback: string, org: OrgDeps = {}, self?: string): string {
  const raw = (() => {
    if (sup?.liaison === 'up') return self ?? fallback;
    if (sup?.seat) return sup.seat;
    if (sup?.duty) { try { return orgDuty(sup.duty, org); } catch { return fallback; } }
    return fallback;
  })();
  if (!self || raw.trim().toUpperCase() !== self.trim().toUpperCase()) return raw;
  try { return (require('../../kit/liaison/index.js') as typeof import('../../kit/liaison/index.js')).liveEscalationTarget(self, raw); } catch { return raw; }
}

/** The L0 card for a refused agent.yaml: one per distinct error set (key = digest), so a storm of ticks mails once. */
export function refusalReport(id: string, errors: readonly string[], to: string): { key: string; to: string; body: string } {
  const digest = createHash('sha256').update(errors.join('\n')).digest('hex').slice(0, 12);
  return {
    key: `agent-yaml-refused:${id}:${digest}`, to,
    body: `[${id} → L0 ${to}] agent.yaml 거부 — 이 정의로는 돌지 않는다(정의 전 기본 몸으로만 돈다) · 오류 ${errors.length}: ${errors.slice(0, 4).join(' · ').slice(0, 600)} · 확인: eln loop agent lint ${id}`,
  };
}
