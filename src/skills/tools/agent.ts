import { heavyTestFiles } from '../../agent/heavy-make.js';
import { atLeast } from '../../worker/work-limits.js';
import { compareTurnEvents, type TurnEvent } from '../../turn-capsule/contract.js';
import { a5Wordings } from '../../turn-capsule/a5-wording.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
// ── Agent tool (Claude Code-compatible Task spawn) ──
//
// Lets a skill's LLM delegate a focused unit of work to a sub-agent
// running in its own context window. Independent implementation;
// spawn behaviour modelled on Claude Code's Agent UX (no code taken):
// the parent calls Agent({ prompt,
// subagent_type? }), we resolve the named agent (or fall back to
// 'general-purpose'), spawn a fresh task on the global registry, and
// stream its final text back as the tool_result.
//
// Why this exists:
// - Multi-agent skills (e.g. stochastic-multi-agent-consensus) want
//   to fan out N expert personas, each doing independent research with
//   its own omni-crawl/omni-market calls. Without Agent the parent
//   chat LLM has no way to spawn workers, so it just loops re-reading
//   personas.json until TOOL_LOOP_MAX_TURNS_DEFAULT exhausts.
// - Sub-agent contexts are isolated — re-reads of large files (60KB
//   personas.json, factsheets, etc.) live in the child's history and
//   never bloat the parent. The parent only sees the child's final
//   message.
// - Each sub-agent gets its own maxTurns budget (default 20) so a
//   complex worker can do 5+ tool rounds without crowding the
//   parent's loop budget.
//
// Recursion: a child may spawn one grandchild. The grandchild's catalog
// excludes Agent, bounding the tree independently of the registry hop cap.
//
// Debug instrumentation: every spawn / completion / error / tool
// call emits a debug.log event under category `agent.*` so /debug
// mirror users see live progress when sub-agents run inside a skill.

import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { debug } from '../../debug/log.js';
import { emitTurnLife } from '../../debug/turn-life.js';
import { CAPSULE_SYNC_CAP_MS } from '../../turn-capsule/contract.js';
import { denyBothShells } from '../../tool-runtime/tool-policy.js';
import type { LLMProvider } from '../../llm/types.js';
import {
  globalAgentRegistry, collectAgentText,
} from '../../agent/registry.js';
import { rewireGlobalTaskNotifications } from '../../agent/task-notification.js';
import { enhanceAgentResultWithSeed } from '../../agent/seed.js';
import { resolveAgent } from '../../agent/loader.js';
import { resolveAgentLayered } from '../../agent/definition-registry.js';
import type { AgentDefinition } from '../../agent/types.js';
import { getSessionCwd, setSessionCwd } from '../../session/working-dir.js';
import { withSearchToolkit } from '../../agent/search-toolkit.js';
import { runInSearchLoopScope } from './search-loop-guard.js';
import {
  agentCacheKey, dedupeStub, logDedupHit, type SessionCache,
  DEDUP_CASCADE_HALT_THRESHOLD, CONSECUTIVE_DEDUP_BLOCK_THRESHOLD,
} from '../../session/cache.js';
import {
  ensureDefaultAgentWorkerBridge,
  getActiveAgentWorkerBridge,
  type AgentWorkerBridge,
} from '../../nexus/worker-registry/agent-worker.js';
import { loadWorkerCapabilityPolicy } from '../../worker/capability-policy.js';
import { isHeavyLaunch, liveSubagentCeiling, loadSubagentScaleOutPolicy, placeSubagent, type SubagentEnvelope } from '../../worker/subagent-scale-out.js';
import { NoProgressGuard } from '../../worker/no-progress-guard.js';
import { activeSubagentOverflow, createLiveSubagentOverflow, remoteTaskHosts, runRemoteWithRedispatch, sessionRemoteLedger, type LiveOverflowOptions, type RemoteRunOutcome } from '../../worker/subagent-overflow.js';

/** CAPSULE-RUN-TO-COMPLETION (대표 12-03 22:5x «서브에이전트도 끝까지 · 툴·미션 수행에 제약이 없어야») — the default and the
 *  ceiling of a subagent's tool loop are policy values (graphs/policies/worker-capability.yaml `subagent`), not code
 *  constants. 12-02 msb1: with the old 20/50 an eln subagent finished 0/11 code cells (a medium cell needs ~40 tool calls). */
export function agentToolDefaultMaxTurns(): number {
  return loadWorkerCapabilityPolicy().subagent.defaultMaxTurns;
}

/** The most a caller may ask for with `max_turns` — runaway protection only (repeat guards stop a loop without progress). */
export function agentToolMaxTurnsCeiling(): number {
  return loadWorkerCapabilityPolicy().subagent.maxTurnsCeiling;
}

/** Per-session policy cap bounded by host capacity; excess work overflows or queues,
 *  and explicit wait_for_slot=false refuses before recording a cache entry. */
export const AGENT_TOOL_BACKGROUND_FANOUT_CEILING: number = Math.min(loadSubagentScaleOutPolicy().sessionFanoutCeiling, liveSubagentCeiling().ceiling);

/** Clamp a caller-supplied `max_turns` onto `[1, policy ceiling]`.
 *  Non-finite / omitted values fall back to the policy default. */
export function resolveAgentToolMaxTurns(requested: unknown): number {
  if (typeof requested === 'number' && Number.isFinite(requested)) {
    return Math.max(1, Math.min(agentToolMaxTurnsCeiling(), Math.floor(requested)));
  }
  return agentToolDefaultMaxTurns();
}

/** Strip the Agent tool so nesting stays one level: children never see
 *  Agent, so they cannot spawn grandchildren through this dispatcher. */
export function stripAgentToolForOneLevelNesting<T extends { name: string }>(
  tools: readonly T[],
): T[] {
  return tools.filter(t => t.name !== 'Agent');
}

/** Live `run_in_background` tasks occupy fan-out slots until they terminal.
 *  Counts a task list (e.g. `globalAgentRegistry.list()`). `dispatchAgent`
 *  enforces the per-session ceiling over its own reservation ledger
 *  (`backgroundFanoutSlots`) instead — see that field's doc. */
export function countLiveBackgroundFanout(
  tasks: ReadonlyArray<{ background?: boolean; queued?: boolean; state?: string }>,
): number {
  let n = 0;
  for (const task of tasks) {
    if (!task.background || task.queued) continue;
    if (task.state === 'done' || task.state === 'error' || task.state === 'aborted') continue;
    n++;
  }
  return n;
}

/** Fallback fan-out session key for dispatches that carry no
 *  `sessionCache` (agent-cli, one-off callers). All of their slots share
 *  one process-wide bucket so the ceiling still binds for them. */
const UNSCOPED_BACKGROUND_FANOUT_SESSION: object = Object.freeze({});

/** Fan-out slots by session (the dispatching session's `SessionCache`
 *  identity; WeakMap so a dropped session releases its key together with
 *  the cache instance). A slot is RESERVED in the same synchronous block
 *  as the ceiling check inside `dispatchAgent` — concurrent dispatches
 *  that interleave at the async definition-resolution awaits cannot all
 *  pass the check before any of them registers — and RELEASED when the
 *  registered task reaches a terminal state (done/error/aborted) via
 *  `globalAgentRegistry.onTaskDone`. A dispatch that throws before it
 *  registers releases its own reservation (see
 *  `releaseReservedFanoutSlot` inside `dispatchAgent`). */
let backgroundFanoutSlots = new WeakMap<object, number>();
let totalReservedBackgroundSlots = 0;

/** Reserve one fan-out slot for `session`. */
function reserveBackgroundFanoutSlot(session: object): void {
  backgroundFanoutSlots.set(session, countSessionBackgroundFanout(session) + 1);
  totalReservedBackgroundSlots += 1;
}

/** Count this session's live fan-out slots (reserved or running). */
export function countSessionBackgroundFanout(session: object): number {
  return backgroundFanoutSlots.get(session) ?? 0;
}

/** Release one of this session's fan-out slots (floors at zero) and hand the
 *  freed slot to the next waiting launch (see `admitNextBackgroundAdmission`). */
function releaseBackgroundFanoutSlot(session: object): void {
  const live = backgroundFanoutSlots.get(session);
  if (live === undefined || live <= 0) {
    backgroundFanoutSlots.delete(session);
  } else {
    if (live === 1) backgroundFanoutSlots.delete(session);
    else backgroundFanoutSlots.set(session, live - 1);
    totalReservedBackgroundSlots = Math.max(0, totalReservedBackgroundSlots - 1);
  }
  admitNextBackgroundAdmission(session);
}

/** Admission class for a waiting background launch. A launch that names a
 *  concrete agent definition is a SUBAGENT spawn (the parent asked for a
 *  specific worker); the default general-purpose fan-out is a GENERAL worker.
 *  Subagent spawns enter the shared queue first because they carry the
 *  parent's explicit delegation intent — a general worker can be re-issued
 *  in the foreground at no cost, a named subagent cannot. */
export type BackgroundAdmissionPriority = 'subagent' | 'general';

/** A launch waiting for a fan-out slot. `seq` is the process-wide arrival
 *  ordinal; equal-priority entries are admitted oldest-first (FIFO). */
export interface BackgroundAdmissionEntry {
  priority: BackgroundAdmissionPriority;
  seq: number;
}

/** Pick the index of the next entry to admit from a waiting queue: subagent
 *  entries before general ones, oldest (`seq`) first inside a class.
 *  Returns -1 for an empty queue. Pure — the queue order itself never has to
 *  be pre-sorted. */
export function selectNextAdmissionIndex(
  entries: readonly BackgroundAdmissionEntry[],
): number {
  const asEvent = (entry: BackgroundAdmissionEntry): TurnEvent => ({
    id: '', dedupeKey: '', text: '',
    source: entry.priority === 'subagent' ? 'human' : 'urgent-mail',
    arrivedAt: entry.seq,
  });
  let best = -1;
  for (let i = 0; i < entries.length; i++) {
    if (best < 0 || compareTurnEvents(asEvent(entries[i]!), asEvent(entries[best]!)) < 0) best = i;
  }
  return best;
}

/** Classify a dispatch for admission priority (see BackgroundAdmissionPriority). */
export function classifyBackgroundAdmissionPriority(
  requestedType: string,
): BackgroundAdmissionPriority {
  return requestedType === 'general-purpose' ? 'general' : 'subagent';
}

interface QueuedBackgroundAdmission extends BackgroundAdmissionEntry {
  admit: () => void;
  abandon: () => void;
}

/** The SHARED waiting queue, per session (same scope as the slot ledger, so
 *  a busy session's waiters cannot head-of-line block another session).
 *  Entries live only while the fan-out ceiling is full; waiting is the
 *  default, and only a launch that explicitly passed `wait_for_slot=false`
 *  keeps the immediate `background-fanout-limit` refusal. */
let backgroundAdmissionQueues = new WeakMap<object, QueuedBackgroundAdmission[]>();
let backgroundAdmissionSeq = 0;
const activeBackgroundWaiters = new Set<() => void>();

/** Reset all fan-out slot reservations and waiting queues when the task
 *  registry is cleared between tests so dropped tasks never leak slots. */
function resetBackgroundFanoutState(): void {
  backgroundFanoutSlots = new WeakMap<object, number>();
  totalReservedBackgroundSlots = 0;
  backgroundAdmissionQueues = new WeakMap<object, QueuedBackgroundAdmission[]>();
  const waiters = [...activeBackgroundWaiters];
  activeBackgroundWaiters.clear();
  for (const abandon of waiters) {
    try { abandon(); } catch { /* best-effort abandon */ }
  }
}

let notificationWireNeedsReset = false;
globalAgentRegistry.onClear(() => {
  resetBackgroundFanoutState();
  notificationWireNeedsReset = true;
});

const SUBAGENT_SLOT_LEAK_PROBE_KEY = Symbol.for('elanous.subagentSlotLeakProbe');
(globalThis as Record<symbol, unknown>)[SUBAGENT_SLOT_LEAK_PROBE_KEY] = () => ({
  slots: totalReservedBackgroundSlots,
  queued: activeBackgroundWaiters.size,
  liveTasks: countLiveBackgroundFanout(globalAgentRegistry.list()),
});

/** Park this launch on the session's shared queue and resolve `true` when it
 *  is admitted — the admitting release has ALREADY reserved the slot for it,
 *  so no dispatch can slip in between the handoff and the spawn. Resolves
 *  `false` when the caller's abort signal fires while it waits. */
function waitForBackgroundFanoutSlot(
  session: object,
  priority: BackgroundAdmissionPriority,
  signal?: AbortSignal,
): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const entry: QueuedBackgroundAdmission = {
      priority,
      seq: backgroundAdmissionSeq++,
      admit: () => finish(true),
      abandon: () => finish(false),
    };
    // Always mutate the CURRENT queue (never a snapshot): entries settle out of
    // order under priority admission, and writing back a stale array would
    // resurrect an entry that was already admitted or abandoned.
    function finish(admitted: boolean): void {
      if (settled) return;
      settled = true;
      activeBackgroundWaiters.delete(entry.abandon);
      signal?.removeEventListener('abort', onAbort);
      const rest = (backgroundAdmissionQueues.get(session) ?? []).filter(e => e !== entry);
      if (rest.length > 0) backgroundAdmissionQueues.set(session, rest);
      else backgroundAdmissionQueues.delete(session);
      resolve(admitted);
    }
    const onAbort = (): void => { entry.abandon(); };
    const queue = backgroundAdmissionQueues.get(session) ?? [];
    queue.push(entry);
    backgroundAdmissionQueues.set(session, queue);
    activeBackgroundWaiters.add(entry.abandon);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Admit exactly one waiter for a slot that just opened, reserving the slot
 *  in this same synchronous block as the release. Selection is delegated to
 *  the pure `selectNextAdmissionIndex` (subagent first, FIFO inside a class). */
function admitNextBackgroundAdmission(session: object): void {
  const queue = backgroundAdmissionQueues.get(session);
  if (!queue || queue.length === 0) return;
  const index = selectNextAdmissionIndex(queue);
  if (index < 0) return;
  const entry = queue[index]!;
  reserveBackgroundFanoutSlot(session);
  entry.admit();
}

let defaultLiveOverflow: ReturnType<typeof createLiveSubagentOverflow> | undefined;

/** SUBAGENT-SCALE-OUT — one launch past the local ceiling, sent with the same envelope to a worker host through the bound
 *  overflow port, opening a live port if none is bound. Returns the background receipt, or null when the launch stays local (no free host · remote budget
 *  or live cap spent). The registered task is completed exactly once (a terminal task is never re-completed), so the parent
 *  receives one <task-notification> per child whichever body ran it; an offline host re-dispatches; with no host left the
 *  launch falls back to an awaited local run (it waits for a local slot like any queued launch). */
async function overflowSubagentLaunch(input: {
  session: object;
  args: Record<string, unknown>;
  opts: DispatchAgentOpts;
  description: string;
  prompt: string;
  requestedType: string;
  cid: string;
  maxTurns: number;
  completionDelivery: 'follow-up' | 'supplement';
  budgetMinutes?: number;
}): Promise<AgentToolResult | null> {
  const policy = loadSubagentScaleOutPolicy();
  const port = activeSubagentOverflow() ?? (input.opts.overflowLiveOptions
    ? createLiveSubagentOverflow(input.opts.overflowLiveOptions)
    : (defaultLiveOverflow ??= createLiveSubagentOverflow({ timeoutMs: policy.overflow.remoteTimeoutMin * 60_000 })));
  const ledger = sessionRemoteLedger(input.session);
  // Discovery can involve network probes. Do not hold the queue receipt behind
  // them: a late discovery is observation only and must never launch a child.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hosts;
  try {
    hosts = await Promise.race([
      port.hosts(),
      // Bound host discovery so a stalled probe cannot delay the local queue receipt; source: #63652.
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 50); }),
    ]);
  } catch (error) {
    debug.log('agent.spawn', 'overflow-hosts-unreadable', { cid: input.cid, error: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (hosts === null) {
    debug.log('agent.spawn', 'overflow-hosts-timeout', { cid: input.cid }, { level: 'warn' });
    return null;
  }
  const envelope: SubagentEnvelope = {
    taskId: '', description: input.description, prompt: input.prompt, subagentType: input.requestedType, depth: 0,
    ...(input.budgetMinutes !== undefined ? { budgetMinutes: input.budgetMinutes } : {}),
  };
  const placement = placeSubagent({
    envelope, localLive: countSessionBackgroundFanout(input.session), localCeiling: AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
    hosts, tried: [], remoteLive: ledger.remoteLive, remoteDispatched: ledger.remoteDispatched, policy,
  });
  if (placement.kind !== 'remote') {
    debug.log('agent.spawn', 'overflow-stays-local', { cid: input.cid, placement: placement.kind, reason: 'reason' in placement ? placement.reason : '' });
    return null;
  }
  const task = globalAgentRegistry.register(FALLBACK_GENERAL_PURPOSE, input.prompt);
  task.background = true;
  task.label = input.description;
  task.completionDelivery = input.completionDelivery;
  task.state = 'running';
  task.startedAt = Date.now();
  if (input.opts.parentSessionId) task.parentSessionId = input.opts.parentSessionId;
  task.correlationId = input.cid;
  ledger.remoteLive++;
  ledger.remoteDispatched++;
  remoteTaskHosts.set(task.id, placement.host);
  globalAgentRegistry.notifyTaskStart(task);
  debug.log('agent.spawn', 'overflow-remote', {
    cid: input.cid, taskId: task.id, host: placement.host, target: placement.target, reason: placement.reason,
    remoteLive: ledger.remoteLive, remoteDispatched: ledger.remoteDispatched,
  });
  const finish = (ok: boolean, text: string): void => {
    const t = globalAgentRegistry.get(task.id);
    if (!t || t.state === 'done' || t.state === 'error' || t.state === 'aborted') return;
    t.state = ok ? 'done' : 'error';
    t.result = text;
    if (!ok) t.error = text;
    t.finishedAt = Date.now();
    globalAgentRegistry.notifyTaskDone(t);
  };
  void (async () => {
    let outcome: RemoteRunOutcome;
    try {
      outcome = await runRemoteWithRedispatch({
        env: { ...envelope, taskId: task.id }, first: { host: placement.host, target: placement.target }, policy,
        hosts: () => port.hosts(),
        runRemote: (e, host, target) => port.runRemote(e, host, target, task.controller.signal),
        onRedispatch: (from, to) => { if (to) remoteTaskHosts.set(task.id, to); debug.log('agent.spawn', 'overflow-redispatch', { cid: input.cid, taskId: task.id, from, to }, { level: 'warn' }); },
      });
    } catch (error) {
      outcome = { kind: 'result', result: { ok: false, output: `child crashed on ${placement.host}: ${error instanceof Error ? error.message : String(error)}` }, ranOn: placement.host, redispatches: 0 };
    } finally {
      ledger.remoteLive = Math.max(0, ledger.remoteLive - 1);
    }
    if (outcome.kind === 'result') { finish(outcome.result.ok, outcome.result.output); return; }
    remoteTaskHosts.set(task.id, 'local');
    debug.log('agent.spawn', 'overflow-local-fallback', { cid: input.cid, taskId: task.id, reason: outcome.reason }, { level: 'warn' });
    try {
      const local = await dispatchAgent({ ...input.args, run_in_background: false }, { ...input.opts, awaitResult: true, signal: task.controller.signal });
      finish(true, local.output);
    } catch (error) {
      finish(false, error instanceof Error ? error.message : String(error));
    }
  })();
  return {
    output: `(running on worker host ${placement.host} — taskId=${task.id})`, agent: input.requestedType, cid: input.cid,
    durationMs: 0, maxTurns: input.maxTurns, taskId: task.id, background: true,
  };
}

/** Fallback agent when subagent_type is missing or unresolvable. The
 *  loader picks this up from src/agents/general-purpose.md — built
 *  inline below as a defensive default in case that file is removed. */
const FALLBACK_GENERAL_PURPOSE: AgentDefinition = {
  name: 'general-purpose',
  description: 'Default sub-agent — full tool access, focused execution',
  systemPrompt:
    'You are a sub-agent spawned by a parent task. Run the work in the prompt to ' +
    'completion using the tools you have, then return ONE final message containing ' +
    'the deliverable. The parent provides the available tool catalog; Agent recursion is removed ' +
    'and all calls still pass through the parent dispatcher and its policy checks. ' +
    'Be terse — your output goes back into the parent\'s context.',
};

export interface AgentToolArgs {
  description: string;
  prompt: string;
  subagent_type?: string;
  max_turns?: number;
  /** CAPSULE-POOL-SHORT-LANE — `short`: a ≤10 min background capsule for one triaged action (cap 8 per seat, apart
   *  from the long lane's 3). */
  lane?: 'short' | 'long';
  /** Short lane: the subject key (e.g. `pr:40036`, `cell:MAIL-TRIAGE-TASKQUEUE`, `msg:123`) — one live capsule per key. */
  key?: string;
  /** ROADMAP-agent-surface-deferred-tools-2026-05-13 Wave 5 E1 —
   *  per-spawn registry isolation (Gemini CLI pattern). When set,
   *  the sub-agent sees ONLY tools whose name is in `allow` and NOT
   *  in `deny`. Composes with the agent-definition's `tools` /
   *  `disallowedTools` lists — the LLM-supplied filter narrows the
   *  intersection further (cannot widen). Use for deep-research /
   *  omni-crawl style spawns where you want a read-only worker.
   *  Empty `allow` = pure text (no tools); omitted = no extra filter. */
  tool_filter?: {
    allow?: string[];
    deny?: string[];
  };
  // ── PFC-S1 P1 additions ─────────────────────────────────────────
  /** When true, dispatcher returns immediately with a taskId. The
   *  child keeps running; completion emits a task-notification
   *  (P2) which the parent sees in the next turn's user message. */
  run_in_background?: boolean;
  /** How a background completion reaches an idle parent TUI. */
  completion_delivery?: 'follow-up' | 'supplement';
  /** Best-effort wall-clock budget for a research child, in minutes. */
  budget_minutes?: number;
  /** Explicit tests enable local heavy edit/test/repair execution. */
  test_files?: string[];
  /** Default true (opt-out): a background launch that hits the fan-out
   *  ceiling WAITS on the session's shared admission queue and spawns as
   *  soon as a live background agent terminals (subagent waits are
   *  admitted before general-purpose ones, FIFO inside each class). Only
   *  an explicit `false` keeps the immediate `background-fanout-limit`
   *  refusal. */
  wait_for_slot?: boolean;
  /** UI label for this spawn — shown on agent-roster so siblings
   *  sharing a definition are distinguishable. Takes precedence
   *  over `description` as task.label. */
  name?: string;
  /** Team context for this spawn. Stamped on task.teamName so
   *  SendMessage can resolve same-team delivery. When omitted and
   *  the parent is itself a team member, inherits via ambient
   *  context (wired in P4). */
  team_name?: string;
  /** "worktree" creates a new git worktree and pins the child there;
   *  if the session cwd is outside a git repo, it falls back to "cwd"
   *  and reports the applied strategy. "cwd" pins the child to the
   *  current session working directory without creating a worktree. */
  isolation?: 'worktree' | 'cwd';
  /** Permission mode hint injected into the child's system prompt.
   *  'plan' = plan-mode style (no writes), 'auto' = approve-all,
   *  'default' = normal. Prepended as a <system-reminder>. */
  mode?: 'plan' | 'auto' | 'default';
}

export interface AgentToolResult {
  /** Providers actually observed answering the child, not the requested route. */
  answeredBy?: import('../../agent/types.js').AnsweredBrain[];
  /** Final assistant text — what the parent sees as the tool_result.
   *  For background spawns this is a stub message; the real output
   *  arrives via task-notification (P2). */
  output: string;
  agent: string;
  /** Debug correlation id stamped on every `agent.spawn.*` / `agent.done.*`
   *  / `agent.error.*` record for this dispatch. Returning it makes the
   *  observation axis usable from the CALL SITE: a caller can pair its own
   *  dispatch against the log stream without guessing. Prior to this the id
   *  existed only inside the log payloads, so anyone counting the axis had
   *  to fall back on `dispatch − finish`, which is structurally wrong for
   *  background spawns (see `background-finish` below).
   *
   *  ⚠️ Declared OPTIONAL although `dispatchAgent` sets it on every return
   *  path (all three were audited). The reason is a gate constraint, not a
   *  design one: `scripts/ci-typecheck-changed.ts` escalates any new
   *  *required* field on an exported type to a whole-repository typecheck,
   *  and that scope currently carries 74 pre-existing non-exempt errors
   *  (measured 2026-08-23 against `tsconfig.gate.json`; none of them in this
   *  file). Marking it required would therefore fold someone else's type
   *  debt into this change. Consumers may treat it as always present when
   *  the promise resolves. */
  cid?: string;
  durationMs: number;
  /** Wall-clock turn count we authorised (not the number actually consumed —
   *  the runner doesn't currently expose that, so we report the budget). */
  maxTurns: number;
  taskId: string;
  /** PFC-S1 P1: true when run_in_background was passed. Parent can
   *  use this to route follow-up prompts ("check on task X"). */
  background?: boolean;
  /** Child working directory when an isolation strategy set one. */
  cwd?: string;
  /** Isolation actually applied to the child. A worktree request from a
   *  non-git session falls back to the session cwd and reports `cwd`. */
  isolation?: 'worktree' | 'cwd';
}

export function buildAgentTool(): LLMToolSpec {
  const w = a5Wordings();
  return {
    name: 'Agent',
    description:
      'Delegate a focused unit of work to a sub-agent that runs in its own ' +
      'context window. Use this when:\n' +
      '  • The work would consume a lot of tool output you do not need to keep in your own history (e.g. large file reads, long bash output).\n' +
      '  • You want to fan out N independent workers in parallel — call Agent N times in the same turn; each runs independently.\n' +
      '  • A SKILL.md instructs you to "spawn N expert agents" / "use the Agent tool" — that is exactly this tool.\n' +
      '\n' +
      'Delegate heavy multistep work that would overflow your context, fan out independent units in parallel, ' +
      w.agentLaunchContract +
      'starts with no memory of your conversation.',
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description: 'Short label for the spawned task (3–8 words). Shown in logs / debug mirror.',
        },
        prompt: {
          type: 'string',
          description: 'The full task / instructions for the sub-agent. Be specific and self-contained — the worker has no access to your prior conversation.',
        },
        difficulty: { type: 'string', enum: ['easy', 'medium', 'heavy'], description: 'Cell difficulty: easy for bounded read-only verbs, heavy for complex implementation. The runtime chooses the brain.' },
        subagent_type: {
          type: 'string',
          description: 'Optional. Name of a pre-registered agent definition (loaded from src/agents/*.md or ~/.claude/agents/*.md). When omitted, falls back to "general-purpose".',
        },
        max_turns: {
          type: 'number',
          description: 'Optional tool-loop budget for the sub-agent. Omit it: there is no limit and the sub-agent runs to completion. Set it only for a quick lookup.',
        },
        run_in_background: {
          type: 'boolean',
          description: w.agentRunInBackground,
        },
        completion_delivery: {
          type: 'string',
          enum: ['follow-up', 'supplement'],
          description: 'Background-only routing. supplement adds one concise chat line when the child finishes and never opens a new TUI turn; follow-up keeps default result retrieval.',
        },
        test_files: {
          type: 'array', items: { type: 'string' },
          description: 'Heavy implementation: explicit relative *.test.ts paths. Runs these plus mandatory ratchets, repairs until GREEN or policy budget exhausted, then returns the patch for harvest.',
        },
        budget_minutes: {
          type: 'number',
          minimum: 1,
          maximum: 60,
          description: 'Background-only best-effort wall-clock research budget. Ask the child to stop researching at this point and return currently verified evidence; default 8 minutes for supplement delivery.',
        },
        wait_for_slot: {
          type: 'boolean',
          description: w.agentWaitForSlot,
        },
        reason: {
          type: 'string',
          description: 'Required. One line: why this is delegated instead of done directly by you. Shown on the spawn line. A spawn without a reason, a duplicate of work already delegated, a verification of an agent that is still running, or a 4th concurrent long-lane agent (9th short-lane) is refused — do small ledger/CLI work yourself.',
        },
        lane: {
          type: 'string',
          enum: ['short', 'long'],
          description: 'Optional. "short" = a quick background capsule for ONE action item from mail (reply, check, small fix): brief + done criteria, stopped after 10 minutes or ~40k tokens, up to 8 at once, one per key. Default "long" (up to 3 at once).',
        },
        key: {
          type: 'string',
          description: 'Short lane only: the subject this capsule works — pr:<n>, cell:<ID>, or msg:<id>. A second short capsule for the same key is refused while the first runs.',
        },
        name: {
          type: 'string',
          description: 'Optional UI label for this spawn (shown in agent-roster / logs). Useful when fanning out N workers with the same subagent_type — give each a distinct name so the roster can tell them apart.',
        },
        team_name: {
          type: 'string',
          description: 'Optional team context. Spawns sharing a team_name can reach each other via SendMessage. Omit for standalone spawns.',
        },
        isolation: {
          type: 'string',
          enum: ['worktree', 'cwd'],
          description: 'Optional isolation strategy. "worktree" creates a fresh git worktree + branch and pins the child there; outside a git repo it falls back to "cwd" and reports that applied value. "cwd" explicitly runs in the session working directory.',
        },
        mode: {
          type: 'string',
          enum: ['plan', 'auto', 'default'],
          description: 'Permission-mode hint for the child. "plan" discourages writes, "auto" approves-all, "default" normal. Prepended to the child system prompt as a reminder; the host permission gate still applies.',
        },
        tool_filter: {
          type: 'object',
          description: 'Optional per-spawn tool filter. The sub-agent inherits the parent\'s full tool registry by default; usually omit this field. Only `deny` is applied (hide specific tools). `allow` is ignored unless the user explicitly enabled narrowing, so do not try to restrict the child with it.',
          properties: {
            allow: {
              type: 'array',
              items: { type: 'string' },
              description: 'Ignored by default (the child keeps every tool). Applied only when the user explicitly enabled narrowing; then unknown names are ignored with a warning and a filter that would leave 0 tools is refused (NOT SPAWNED).',
            },
            deny: {
              type: 'array',
              items: { type: 'string' },
              description: 'Blacklist of tool names hidden from the sub-agent even if allow includes them.',
            },
          },
          additionalProperties: false,
        },
      },
      required: ['description', 'prompt', 'reason'],
    },
  };
}

export interface DispatchAgentOpts {
  /** Internal admission observations; never model-controlled. */
  onAdmissionWait?: () => void;
  onAdmissionStart?: () => void;
  onVisibleText?: (text: string) => void;
  /** Trusted host's external-device overrides for an unbound live overflow port. */
  overflowLiveOptions?: LiveOverflowOptions;
  /** Internal collaboration selection and outside-world seam. */
  brainWorld?: import('../../agent/brain.js').SubagentBrainWorld;
  /** Observed child output/tool progress (trusted host only). */
  onChildProgress?: () => void;
  /** Internal in-process callers only (never model-reachable, not a tool arg):
   *  run the child as an awaited foreground task and return its real result.
   *  Bypasses explicit background mode, the 10 s capsule sync-cap detach
   *  and the queue-ticket detach. The caller bounds the wait with `signal`. */
  awaitResult?: boolean;
  /** Owning conversation session, copied to background completion receipts. */
  parentSessionId?: string;
  /** Registry parent for a nested Agent call; omitted for a top-level child. */
  parentTaskId?: string;
  /** Tools the host makes available. When omitted, the child is text-only. */
  hostTools?: LLMToolSpec[];
  /** Host-selected cwd when there is no parent session (e.g. MCP). */
  cwd?: string;
  /** Dispatcher the parent uses for tool calls. The sub-agent reuses
   *  this so all I/O hits the same Bash/Read/etc. implementations. */
  dispatchTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Trusted host factory for a child-specific catalog. The model never
   *  controls this value; the isolation owner supplies the child cwd. */
  buildChildToolCatalog?: (cwd: string) => {
    specs: LLMToolSpec[];
    dispatch: (name: string, args: Record<string, unknown>) => Promise<unknown>;
    workingDirectory: string;
  };
  /** Allow the default general-purpose worker to inherit this host's catalog.
   *  Opt-in for the TUI's policy-filtered catalog; CLI and MCP keep their
   *  agent-definition allowlists unless they explicitly request inheritance. */
  inheritGeneralPurposeToolCatalog?: boolean;
  /** Host-owned capability boundary: do not augment a pinned catalog. */
  exactToolCatalog?: boolean;
  /** Provider override (test stubs). When omitted, runner picks via
   *  agent definition's `model` field or parent default. */
  provider?: LLMProvider;
  previousMakers?: readonly import('../../kit/union-spec/another-maker.js').Maker[];
  /** Abort signal — sub-agent cancels when the parent skill aborts. */
  signal?: AbortSignal;
  /** Admission and actual spawn notifications for a bounded caller. */
  lifecycle?: { waiting(): void; started(taskId?: string): void };
  /** Resolver for agent definitions. Defaults to the global cache via
   *  resolveAgent(). Tests inject a stub. */
  resolveAgentDef?: (name: string) => AgentDefinition | undefined;
  /** Session-scoped dedup cache. When a parent loops by re-spawning
   *  the same (description + subagent_type + prompt) we short-circuit
   *  the second attempt with a stub message, freeing turn budget and
   *  preventing the same sub-agent result from re-bloating history. */
  sessionCache?: SessionCache;
  /** P5.1: parent's correlation ID — when this dispatch happens
   *  inside another agent's tool loop, the caller forwards its own
   *  CID so the registry can stamp it on the spawned task. Agent
   *  roster then renders nested agents as a tree. Optional; omitted
   *  at the top-level spawn site (skill-runner → first tool call). */
  parentCorrelationId?: string;
  /** Optional callback for each child tool invocation the sub-agent
   *  issues. Used by the log-pane renderer (Phase F1b) to nest
   *  `  ⎿ Bash(cmd)` / `  ⎿ Read(path)` lines under the parent's
   *  `⏺ Agent(desc)` header. Fires ONCE per child tool_call event
   *  (not on tool_result), so the parent display sees live progress
   *  as the sub-agent works. Ignored when omitted — the streaming
   *  pipeline is unchanged. */
  onChildToolCall?: (event: {
    name: string;
    args: Record<string, unknown>;
    callIdx: number;
  }) => void;
  /** Text deltas from a foreground child; observer failures do not affect it. */
  onChildText?: (delta: string) => void;
  /** Fires once when the sub-agent finishes — used by the Phase F1c
   *  Done-line renderer to emit `  ⎿ Done (N tool uses · X tokens · Ys)`.
   *  The summary fields are strictly observable from inside dispatchAgent
   *  (tool counter + wall-clock + output/prompt char budgets). Callers
   *  that want real provider-reported tokens wire those in later. */
  onDone?: (summary: {
    toolCount: number;
    durationMs: number;
    outputChars: number;
    promptChars: number;
  }) => void;
  /** AGENT-AS-WORKER: optional Nexus worker registry bridge for inline-agent/pane-agent registration,
   *  background els child tab projection, and contract events. Defaults to getActiveAgentWorkerBridge(). */
  workerBridge?: AgentWorkerBridge;
  /** Opt out of lazy default worker-registry bridge initialization in tests. */
  allowDefaultBridge?: boolean;
  /** AGENT-AS-WORKER: calling turn id stamped as `parent` on the worker registry row. */
  parentTurnId?: string;
}

// 검색 묶음(Glob·ListDir·AstGrep·DirectiveSearch·DocsSearch)까지 — src/agents/general-purpose.md 와 같은 순서.
const BUILTIN_GENERAL_PURPOSE_DEFAULT_TOOLS = ['Bash', 'Read', 'Edit', 'Grep', 'WebFetch', 'Glob', 'ListDir', 'AstGrep', 'DirectiveSearch', 'DocsSearch'] as const;

export function dispatchAgent(
  args: Record<string, unknown>,
  opts: DispatchAgentOpts = {},
): Promise<AgentToolResult> {
  // A registry reset drops its notification subscriber. Restore it before
  // accepting addressed work, so its terminal receipt reaches the parent.
  if (notificationWireNeedsReset && opts.parentSessionId) {
    rewireGlobalTaskNotifications();
    notificationWireNeedsReset = false;
  }
  return new Promise((resolve, reject) => {
    let queuedId: string | undefined;
    void dispatchAgentCore(args, opts, (taskId, receipt) => {
      queuedId = taskId;
      resolve(receipt);
    }).then(result => {
      if (!queuedId) resolve(result);
      else if (result.taskId === 'background-fanout-limit') finishQueued('aborted', 'Cancelled while queued');
    }, error => {
      if (!queuedId) reject(error);
      else finishQueued('error', error instanceof Error ? error.message : String(error));
    });
    function finishQueued(state: 'aborted' | 'error', message: string): void {
      const task = queuedId ? globalAgentRegistry.get(queuedId) : undefined;
      if (!task || task.state !== 'pending') return;
      task.state = state;
      task.error = message;
      task.result = message;
      task.finishedAt = Date.now();
      globalAgentRegistry.notifyTaskDone(task);
    }
  });
}

async function dispatchAgentCore(
  args: Record<string, unknown>,
  opts: DispatchAgentOpts,
  onQueued: (taskId: string, receipt: AgentToolResult) => void,
): Promise<AgentToolResult> {
  const dispatchStartedAt = Date.now();
  opts.lifecycle?.waiting();
  const description = typeof args.description === 'string' ? args.description.trim() : '';
  const prompt      = typeof args.prompt === 'string' ? args.prompt : '';
  const requestedType = typeof args.subagent_type === 'string' && args.subagent_type.trim()
    ? args.subagent_type.trim()
    : 'general-purpose';
  // Parents declare difficulty, never a model. The runner selects a subscribed brain by policy and pace.
  // Explicit host-pinned providers retain ownership; unpinned children use the difficulty policy.
  const requestedMaxTurns = resolveAgentToolMaxTurns(args.max_turns);
  const heavyTests = args.test_files === undefined ? undefined : heavyTestFiles({ testFiles: args.test_files as string[] });

  // PFC-S1 P1: new optional fields.
  let runInBackground = args.run_in_background === true && opts.awaitResult !== true;
  const completionDelivery = args.completion_delivery === 'supplement' ? 'supplement' : 'follow-up';
  const requestedBudgetMinutes = typeof args.budget_minutes === 'number' && Number.isFinite(args.budget_minutes)
    ? Math.max(1, Math.min(atLeast(loadWorkerCapabilityPolicy().subagent.budgetMinutesCeiling, 'body_wall_min'), Math.floor(args.budget_minutes)))
    : (completionDelivery === 'supplement' ? 8 : undefined);
  const waitsForSlot = args.wait_for_slot !== false;
  let queuedTaskId: string | undefined;
  const spawnName = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined;
  const teamName = typeof args.team_name === 'string' && args.team_name.trim() ? args.team_name.trim() : undefined;
  const isolation = args.isolation === 'worktree' || args.isolation === 'cwd'
    ? args.isolation
    : undefined;
  const mode = args.mode === 'plan' || args.mode === 'auto' || args.mode === 'default' ? args.mode : undefined;

  if (!description) throw new Error('Agent: description is required');
  if (!prompt)      throw new Error('Agent: prompt is required');
  // SUBAGENT-SCALE-OUT nesting — a child harness run on a worker host IS a subagent (the overflow sets
  // ELANOUS_SUBAGENT_DEPTH=1 on it): it does not fan out again, the same rule as the stripped Agent tool of a local child.
  const inheritedDepth = Number(process.env.ELANOUS_SUBAGENT_DEPTH ?? '0');
  const maxDepth = loadSubagentScaleOutPolicy().maxDepth;
  if (Number.isFinite(inheritedDepth) && inheritedDepth >= maxDepth) {
    return {
      output: `NOT SPAWNED — nested fan-out refused: this process is a subagent (depth ${inheritedDepth}) and does not launch subagents (nesting.max_depth ${maxDepth}). Do the work here.`,
      agent: requestedType, cid: randomUUID().slice(0, 8), durationMs: 0, maxTurns: requestedMaxTurns, taskId: 'nested-fan-out',
    };
  }

  // Minted up-front rather than at the `dispatch` log site so that EVERY
  // exit path — including the dedup short-circuit below, which never reaches
  // that site — can report a correlation id. A caller that gets `cid` back
  // can pair its dispatch against the log stream; a caller that gets the
  // dedup stub still learns which id to look for.
  const debugCorrelationId = randomUUID().slice(0, 8);

  // Session-scoped dedup — if the parent already spawned an Agent
  // with this exact (description + type + prompt) combination, don't
  // burn another turn on the same work. Return a stub that points
  // the parent back to its existing history. Parents stuck in a
  // "keep re-spawning Data Collector" loop escape via this gate.
  const sessionCache = opts.sessionCache;
  const cacheKey = sessionCache
    ? agentCacheKey(requestedType, requestedType, prompt)
    : undefined;
  if (sessionCache && cacheKey) {
    // Key strategy: description is noisy (parents sometimes vary the
    // label between calls); we hash the FUNCTIONAL signature only
    // — subagent_type + prompt. Same prompt to same agent = same
    // expected work, regardless of how the call was labelled.
    const hit = sessionCache.check(cacheKey);
    if (hit) {
      const label = `Agent[${requestedType}] "${description.slice(0, 60)}"`;
      logDedupHit('agent.dedup', label, hit, {
        requestedType,
        description: description.slice(0, 80),
        consecutive: sessionCache.consecutiveHits,
      });

      // Runtime-level block: same treatment as Read. When the parent
      // re-spawns the IDENTICAL Agent call N times in a row without
      // any other tool use in between, throw so the resulting
      // tool_result carries is_error=true. Soft stubs have been
      // observed to produce 6+ retries in the wild; an error break
      // the reflex loop more reliably.
      if (sessionCache.consecutiveHits >= CONSECUTIVE_DEDUP_BLOCK_THRESHOLD) {
        debug.log('agent.dedup', 'consecutive-block', {
          requestedType,
          description: description.slice(0, 80),
          consecutive: sessionCache.consecutiveHits,
          threshold: CONSECUTIVE_DEDUP_BLOCK_THRESHOLD,
        });
        throw new Error(
          `RUNTIME BLOCKED — Agent[${requestedType}] "${description.slice(0, 60)}" ` +
          `has been spawned ${sessionCache.consecutiveHits} times in a row with ` +
          `no intervening progress. The previous sub-agent's final message is in ` +
          `your conversation history above — use that. Spawn an Agent with a ` +
          `DIFFERENT persona (different subagent_type or a substantively different ` +
          `prompt) next turn, OR write your final text answer now. Do NOT repeat ` +
          `this exact spawn.`,
        );
      }

      // Cascade detection kept for forensics only — the HALT message
      // it used to inject was ignored by parent LLMs in practice
      // (session 16 log/debug-20260415144418.log: cascade-halt fired
      // 6× while the parent kept re-spawning regardless) and added
      // ~500 chars of history noise per hit. We now emit the debug
      // event past threshold for traceability but return the normal
      // "spawn a different persona" stub — same message every hit.
      if (sessionCache.totalHits >= DEDUP_CASCADE_HALT_THRESHOLD) {
        debug.log('agent.dedup', 'cascade-threshold', {
          totalHits: sessionCache.totalHits,
          threshold: DEDUP_CASCADE_HALT_THRESHOLD,
          requestedType,
          description: description.slice(0, 80),
        });
      }

      const note =
        `The previous sub-agent's final message is in your conversation above ` +
        `as a tool_result. Use that. If you need additional perspective, spawn ` +
        `an Agent with a DIFFERENT persona (different subagent_type or a ` +
        `substantively different prompt). Do not repeat the same request.`;
      const stub = dedupeStub(label, hit.hits, hit.firstSeenAt, note);
      return {
        output: stub,
        agent: requestedType,
        cid: debugCorrelationId,
        durationMs: 0,
        maxTurns: requestedMaxTurns,
        taskId: 'dedup',
      };
    }
  }

  // ── TUI-AGENT-CAPS-FU: background fan-out ceiling ──
  //
  // The ONE enforcement point for AGENT_TOOL_BACKGROUND_FANOUT_CEILING, and
  // it sits exactly between the dedup short-circuit above and `noteSeen`
  // below on purpose:
  //   • after dedup — a repeat of an already-answered prompt still gets the
  //     dedup stub instead of a fan-out refusal (it never reaches here);
  //   • before `noteSeen` — a refused launch must NOT register its cache
  //     key. Otherwise the caller's retry (same prompt, once a slot opens)
  //     would be answered with "you already got this result" even though no
  //     child ever ran, permanently poisoning the cache with a spawn that
  //     never happened.
  //
  // Live slots are counted over the shared task ledger: `background` tasks
  // that have not reached a terminal state (done / error / aborted). So a
  // slot re-opens the moment any background agent finishes, which is what
  // lets the next launch through again.
  let fanoutSession: object | undefined;
  // Set when the shared admission queue handed this dispatch its slot while it
  // waited (see `admitNextBackgroundAdmission`) — the reservation block below
  // must then not take a second one.
  let fanoutSlotReserved = false;
  {
    // Every child can detach, so reserve a slot before either mode starts.
    // Per-session scope: slots count against THIS session's cache
    // identity (shared fallback bucket for cache-less callers), so a
    // busy OTHER session cannot starve this one's first launch.
    fanoutSession = opts.sessionCache ?? UNSCOPED_BACKGROUND_FANOUT_SESSION;
    // SUBAGENT-SCALE-OUT — a heavy launch (subagent-scale-out.yaml overflow.heavy) goes to a worker host even with a free local
    // slot; with no host it simply runs here. Explicit test contracts stay local until the fleet envelope carries them.
    if (args.test_files === undefined && runInBackground && opts.awaitResult !== true && !opts.parentTaskId && activeSubagentOverflow()
      && countSessionBackgroundFanout(fanoutSession) < AGENT_TOOL_BACKGROUND_FANOUT_CEILING
      && isHeavyLaunch({ taskId: '', description, prompt, subagentType: requestedType, depth: 0,
        ...(requestedBudgetMinutes !== undefined ? { budgetMinutes: requestedBudgetMinutes } : {}) }, loadSubagentScaleOutPolicy())) {
      if (!opts.workerBridge && !getActiveAgentWorkerBridge() && opts.allowDefaultBridge !== false) {
        ensureDefaultAgentWorkerBridge();
      }
      const overflowed = await overflowSubagentLaunch({
        session: fanoutSession, args, opts, description, prompt, requestedType, cid: debugCorrelationId,
        maxTurns: requestedMaxTurns, completionDelivery, ...(requestedBudgetMinutes !== undefined ? { budgetMinutes: requestedBudgetMinutes } : {}),
      });
      if (overflowed) return overflowed;
    }
    if (countSessionBackgroundFanout(fanoutSession) >= AGENT_TOOL_BACKGROUND_FANOUT_CEILING) {
      // Not spawned: no registry task, no provider call, no cache entry.
      // taskId is a sentinel (like 'dedup' above) so a caller can tell a
      // refusal from a real spawn without parsing the prose. The live count
      // is re-read here so an abandoned wait reports the current number.
      const refuseForCeiling = (): AgentToolResult => {
        const liveBackground = countSessionBackgroundFanout(fanoutSession!);
        debug.log('agent.spawn', 'background-fanout-limit', {
          cid: debugCorrelationId,
          requestedType,
          description: description.slice(0, 80),
          liveBackground,
          ceiling: AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
        }, { level: 'warn' });
        return {
          output:
            `NOT SPAWNED — ${liveBackground} background agents are already live and the ` +
            `fan-out ceiling is ${AGENT_TOOL_BACKGROUND_FANOUT_CEILING}. A slot reopens as ` +
            `soon as one of them reaches a terminal state (done/error/aborted); its result ` +
            `then arrives as a task-notification. Wait for one to finish or fold this ` +
            `work into an existing background spawn.`,
          agent: requestedType,
          cid: debugCorrelationId,
          durationMs: 0,
          maxTurns: requestedMaxTurns,
          taskId: 'background-fanout-limit',
        };
      };

      // SUBAGENT-SCALE-OUT — overflow before waiting: with an overflow port bound (TUI boot), a launch past the local ceiling
      // runs with the same envelope as a child harness on a worker host. One registry task, one task-notification, addressed
      // by its task id. An unbound port opens a live adapter; no free host / budget spent → the shared queue below.
      if (args.test_files === undefined && waitsForSlot && opts.awaitResult !== true && !opts.parentTaskId) {
        if (!opts.workerBridge && !getActiveAgentWorkerBridge() && opts.allowDefaultBridge !== false) {
          ensureDefaultAgentWorkerBridge();
        }
        const overflowed = await overflowSubagentLaunch({
          session: fanoutSession, args, opts, description, prompt, requestedType, cid: debugCorrelationId,
          maxTurns: requestedMaxTurns, completionDelivery, ...(requestedBudgetMinutes !== undefined ? { budgetMinutes: requestedBudgetMinutes } : {}),
        });
        if (overflowed) return overflowed;
      }

      // Shared waiting queue — on by default. Only a launch that explicitly
      // passed `wait_for_slot=false` keeps the immediate refusal above, byte
      // for byte.
      if (!waitsForSlot) return refuseForCeiling();

      const admissionPriority = classifyBackgroundAdmissionPriority(requestedType);
      debug.log('agent.spawn', 'background-queue-wait', {
        cid: debugCorrelationId,
        requestedType,
        description: description.slice(0, 80),
        priority: admissionPriority,
        liveBackground: countSessionBackgroundFanout(fanoutSession),
        ceiling: AGENT_TOOL_BACKGROUND_FANOUT_CEILING,
      }, { level: 'warn' });
      // Default admission detaches immediately. Explicit waiters retain their
      // short synchronous wait, but detach when the shared 10-second cap expires.
      const queueController = new AbortController();
      const forwardAbort = () => queueController.abort();
      if (opts.signal?.aborted) forwardAbort();
      else opts.signal?.addEventListener('abort', forwardAbort, { once: true });
      const publishTicket = () => {
        runInBackground = true;
        const task = globalAgentRegistry.register(FALLBACK_GENERAL_PURPOSE, prompt);
        task.controller = queueController;
        task.background = true;
        task.queued = true;
        task.label = description;
        if (opts.parentSessionId) task.parentSessionId = opts.parentSessionId;
        if (opts.parentTaskId) task.parentTaskId = opts.parentTaskId;
        task.correlationId = debugCorrelationId;
        queuedTaskId = task.id;
        onQueued(task.id, {
          output: `(queued for background — taskId=${task.id})`, agent: requestedType,
          cid: debugCorrelationId, durationMs: Date.now() - dispatchStartedAt,
          maxTurns: requestedMaxTurns, taskId: task.id, background: true,
        });
        emitTurnLife('turn-life:capsule-detached', {
          capsuleId: task.id, eventId: randomUUID(), correlationId: debugCorrelationId,
          reason: 'agent-queue', ...(opts.parentSessionId ? { sessionId: opts.parentSessionId } : {}),
        });
      };
      let queueTimer: ReturnType<typeof setTimeout> | undefined;
      if (opts.awaitResult === true) { /* awaited callers wait for the slot without detaching */ }
      else if (args.wait_for_slot === undefined) publishTicket();
      else queueTimer = setTimeout(publishTicket, Math.max(0, CAPSULE_SYNC_CAP_MS - (Date.now() - dispatchStartedAt)));
      try { opts.onAdmissionWait?.(); } catch { /* observer isolation */ }
      const admitted = await waitForBackgroundFanoutSlot(fanoutSession, admissionPriority, queueController.signal);
      if (queueTimer) clearTimeout(queueTimer);
      opts.signal?.removeEventListener('abort', forwardAbort);
      if (!admitted) {
        debug.log('agent.spawn', 'background-queue-abandoned', {
          cid: debugCorrelationId,
          requestedType,
          description: description.slice(0, 80),
          priority: admissionPriority,
          reason: 'aborted-while-waiting',
        }, { level: 'warn' });
        return refuseForCeiling();
      }
      // The admitting release already reserved this dispatch's slot.
      fanoutSlotReserved = true;
      debug.log('agent.spawn', 'background-queue-admit', {
        cid: debugCorrelationId,
        requestedType,
        description: description.slice(0, 80),
        priority: admissionPriority,
        liveBackground: countSessionBackgroundFanout(fanoutSession),
      });
    }
  }

  if (fanoutSession !== undefined && !fanoutSlotReserved) {
    // Atomic reservation: taken in the SAME synchronous block as the
    // ceiling check above, before any await — concurrent dispatches
    // cannot all pass the check and push this session past the ceiling
    // while their definitions resolve. Released when the registered
    // task terminals (see the onTaskDone subscription at spawn); a
    // dispatch that throws before registering releases it in the finally
    // below, including failures from definition resolution and lazy imports.
    reserveBackgroundFanoutSlot(fanoutSession);
  }
  try { opts.onAdmissionStart?.(); } catch { /* observer isolation */ }
  const releaseReservedFanoutSlot = (): void => {
    if (fanoutSession === undefined) return;
    releaseBackgroundFanoutSlot(fanoutSession);
    fanoutSession = undefined;
  };

  try {
  // Resolve the default registry before recording or spawning any child. A broken
  // registry root must not leave an untracked agent running.
  let workerBridge: AgentWorkerBridge | null = opts.workerBridge ?? getActiveAgentWorkerBridge();
  if (!workerBridge && opts.allowDefaultBridge !== false) {
    workerBridge = ensureDefaultAgentWorkerBridge();
  }
  if (sessionCache && cacheKey) {
    sessionCache.noteSeen(cacheKey, `Agent[${requestedType}] ${description.slice(0, 60)}`);
  }

  // Resolve the agent definition. Try the 4-layer resolver first;
  // on miss fall back to general-purpose. PFC-S1 P1 migrates the
  // default from 2-layer (`resolveAgent`) to 4-layer
  // (`resolveAgentLayered`) so project + plugin-builtin definitions
  // are picked up. Tests + legacy callers keep 2-layer shape by
  // passing their own `resolveAgentDef`.
  const resolver = opts.resolveAgentDef ?? resolveAgentLayered;
  let definition = resolver(requestedType);
  if (!definition && requestedType !== 'general-purpose') {
    definition = resolver('general-purpose');
  }
  if (!definition) {
    // Last resort: also try the 2-layer cache (legacy path) so
    // deployments that only shipped the old loader still work.
    definition = resolveAgent(requestedType) ?? resolveAgent('general-purpose');
  }
  if (!definition) {
    definition = FALLBACK_GENERAL_PURPOSE;
  }

  // PFC-S1 P1: apply `mode` as a prepended system-reminder so the
  // child sees the intended permission posture even when the host
  // gate can't enforce it (plan-mode discipline is advisory for
  // sub-agents — writes still hit the real permission check).
  if (mode) {
    const reminder =
      `<system-reminder>\nYou are running in '${mode}' mode. ` +
      (mode === 'plan'
        ? 'Do not write, edit, or run destructive shell commands — produce a plan only.'
        : mode === 'auto'
          ? 'Approvals are pre-granted for this task; still avoid destructive defaults.'
          : 'Standard permission posture.') +
      `\n</system-reminder>`;
    definition = {
      ...definition,
      systemPrompt: `${reminder}\n\n${definition.systemPrompt}`,
    };
  }

  // PX-3 P5: SubagentSpawn hook — lets plugins override the
  // definition (e.g. force Opus for critic), or abort the spawn
  // outright (e.g. budget exhausted). Zero cost when no handlers.
  {
    const { globalHookDispatcher } = await import('../../plugin-hooks/dispatcher.js');
    if (globalHookDispatcher.list('SubagentSpawn').length > 0) {
      const outcome = await globalHookDispatcher.dispatch('SubagentSpawn', {
        parentTaskId: undefined,
        subagentType: requestedType,
        prompt,
        definition,
      });
      if (outcome.abort) {
        throw new Error(`SubagentSpawn denied by hook: ${outcome.abort.reason}`);
      }
      if (outcome.output.overrideDefinition) {
        definition = { ...definition, ...outcome.output.overrideDefinition };
      }
    }
  }

  // PFC-S1 P1: isolation='worktree' → call EnterWorktree runtime.
  // Imported lazily so unit tests that never touch isolation don't
  // drag the git-fs stack into their module graph.
  let childCwd: string | undefined;
  let appliedIsolation: AgentToolResult['isolation'];
  if (isolation === 'cwd') {
    childCwd = opts.cwd ?? getSessionCwd();
    appliedIsolation = 'cwd';
    debug.log('agent.spawn', 'cwd', { agent: definition.name, cwd: childCwd });
  } else if (isolation === 'worktree') {
    const { enterWorktreeRuntime } = await import('../../tool-runtime/git-worktree-runtimes.js');
    const wtName = `${spawnName ?? definition.name}-${debugCorrelationId}`.replace(/[^a-zA-Z0-9._/-]/g, '-');
    // enterWorktreeRuntime.run mutates the parent session cwd via
    // setSessionCwd(path, 'tool'). Capture and restore so Agent(isolation:
    // 'worktree') never leaks the child's worktree into the parent status
    // line — enter_worktree (human-invoked) still moves cwd intentionally.
    const parentCwd = getSessionCwd();
    try {
      const wt = await enterWorktreeRuntime.run({ name: wtName }, { surface: 'skill' as any });
      childCwd = wt.path;
      appliedIsolation = 'worktree';
      debug.log('agent.spawn', 'worktree', {
        cid: debugCorrelationId,
        agent: definition.name,
        worktreePath: wt.path,
        branch: wt.branch,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('is not inside a git repo')) {
        throw error;
      }
      childCwd = opts.cwd ?? getSessionCwd();
      appliedIsolation = 'cwd';
      debug.log('agent.spawn', 'worktree-fallback-cwd', {
        agent: definition.name,
        cwd: childCwd,
        requestedIsolation: 'worktree',
        reason: message,
      }, { level: 'warn' });
    } finally {
      const afterCwd = getSessionCwd();
      if (afterCwd !== parentCwd) {
        setSessionCwd(parentCwd, 'tool');
        debug.log('agent.spawn', 'worktree-parent-cwd-restored', {
          agent: definition.name,
          from: afterCwd,
          to: parentCwd,
        });
      }
    }
  } else {
    childCwd = opts.cwd ?? getSessionCwd();
    debug.log('agent.spawn', 'inherited-cwd', { agent: definition.name, cwd: childCwd });
  }

  // 읽기 전용 캡슐 — 자리 cwd 트리가 낡았으면(origin/main 보다 며칠 뒤) 설정된 최신 체크아웃을 기본 검색 뿌리로 쓴다.
  //   뿌리는 단일 출처 해석기(src/knowledge/search-roots.ts · env ELANOUS_SOURCES > config knowledge.sources)에서만 온다.
  let cwdNotice = '';
  if (childCwd && appliedIsolation !== 'worktree' && definition.permissionMode === 'read-only') {
    const { staleCwdFor } = await import('../../knowledge/stale-cwd.js');
    const stale = staleCwdFor(childCwd);
    if (stale) {
      cwdNotice = `\n\n[cwd] ${childCwd} is ${stale.days} days behind origin/main — this read-only child searches the configured latest checkout ${stale.latestRoot} by default.`;
      debug.log('agent.spawn', 'stale-cwd-rerooted', { cid: debugCorrelationId, agent: definition.name, from: childCwd, to: stale.latestRoot, days: stale.days });
      childCwd = stale.latestRoot;
    }
  }

  let childDispatchTool = opts.dispatchTool;
  let childTools = opts.hostTools ?? [];
  if (childCwd && opts.buildChildToolCatalog) {
    let catalog: ReturnType<NonNullable<DispatchAgentOpts['buildChildToolCatalog']>>;
    try {
      catalog = opts.buildChildToolCatalog(childCwd);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      debug.log('agent.spawn', 'tool-cwd-mismatch', {
        cid: debugCorrelationId,
        agent: definition.name,
        assignedCwd: childCwd,
        reason: 'catalog-factory-failed',
        error: message,
      }, { level: 'warn' });
      throw error;
    }
    childTools = catalog.specs;
    childDispatchTool = catalog.dispatch;
    const canonicalDirectory = (cwd: string): string => {
      try {
        return realpathSync(cwd);
      } catch {
        return resolve(cwd);
      }
    };
    if (canonicalDirectory(catalog.workingDirectory) !== canonicalDirectory(childCwd)) {
      debug.log('agent.spawn', 'tool-cwd-mismatch', {
        cid: debugCorrelationId,
        agent: definition.name,
        assignedCwd: childCwd,
        toolCwd: catalog.workingDirectory,
        reason: 'catalog-working-directory-mismatch',
      }, { level: 'warn' });
    }
  } else if (appliedIsolation === 'worktree') {
    debug.log('agent.spawn', 'tool-cwd-mismatch', {
      cid: debugCorrelationId,
      agent: definition.name,
      assignedCwd: childCwd,
      reason: 'catalog-unavailable-parent-tools-inherited',
    }, { level: 'warn' });
  }

  // 검색 묶음(src/agent/search-toolkit.ts) — 자식 카탈로그에 빠진 AstGrep·DirectiveSearch·DocsSearch 를 더한다
  //   (TUI·MCP·CLI 어느 부모든). 도구가 하나도 없는 자식은 그대로 둔다(«도구 없음» 계약).
  if (childTools.length > 0 && !opts.exactToolCatalog) {
    const toolCwd = childCwd;
    const toolkit = withSearchToolkit(childTools, childDispatchTool, () => toolCwd ?? getSessionCwd());
    childTools = toolkit.tools;
    childDispatchTool = toolkit.dispatch;
    if (toolkit.added.length > 0) debug.log('agent.spawn', 'search-toolkit', { cid: debugCorrelationId, agent: definition.name, added: toolkit.added });
  }
  // A first-level child may spawn one grandchild; the grandchild cannot recurse.
  if (opts.parentTaskId) childTools = stripAgentToolForOneLevelNesting(childTools);
  // Wave 5 E1 — apply per-spawn tool_filter (SUBAGENT-TOOLS-EMPTY · 0.2.36 · 대표 «서브에이전트에 제약이 생기지 않게»).
  //   기본 = 메인과 같은 도구 전부(필터 없음). allow 는 «좁히기»일 때만 — 모르는 이름은 무시하고 경고,
  //   아는 이름이 하나도 없으면 allow 전체를 무시(이름 불일치로 49→0 이 되던 10-22 실물). 결과가 0개면
  //   발사하지 않는다(조용히 빈손 금지 — «0 tools · Blocked» 로 끝나 «✓ done» 처럼 보이던 것).
  //   SUBAGENT-NO-NARROWING(0.2.36 · 대표 22:5x «서브에이전트에 제약 없게») — 모델이 넘긴 allow 는 기본 «무시», deny 만 반영.
  //   (10-22 n8n 실물: 49 → 9 로 좁혀진 자식 둘이 1분 만에 «완료 못함».) 좁히기는 사람이 명시할 때만 — ELANOUS_SUBAGENT_HONOR_ALLOW=1
  //   또는 agent 정의(.md)의 tools 목록(위에서 이미 반영).
  const filtered = applySpawnToolFilter(childTools, args.tool_filter, { honorAllow: subagentHonorsModelAllow() });
  childTools = filtered.tools;
  if (filtered.applied || filtered.unknownAllow.length > 0 || filtered.unknownDeny.length > 0) {
    debug.log('agent.spawn', 'tool-filter', {
      cid: debugCorrelationId,
      allowSize: filtered.allowSize,
      denySize: filtered.denySize,
      available: filtered.available,
      remaining: childTools.length,
      removed: filtered.available - childTools.length,
      ...(filtered.unknownAllow.length ? { unknownAllow: filtered.unknownAllow.slice(0, 20) } : {}),
      ...(filtered.unknownDeny.length ? { unknownDeny: filtered.unknownDeny.slice(0, 20) } : {}),
      ...(filtered.allowIgnored ? { allowIgnored: filtered.allowIgnored } : {}),
    }, filtered.unknownAllow.length || filtered.unknownDeny.length || filtered.allowIgnored ? { level: 'warn' } : undefined);
  }
  if (childTools.length === 0 && filtered.available > 0) {
    debug.log('agent.spawn', 'no-tools-refused', {
      cid: debugCorrelationId, requestedType, description: description.slice(0, 80),
      available: filtered.available, denySize: filtered.denySize,
    }, { level: 'warn' });
    return {
      output:
        `NOT SPAWNED — the tool_filter would leave this sub-agent with 0 of ${filtered.available} tools, ` +
        `so it could not read files or run commands. Omit tool_filter to inherit the parent's full tool set, ` +
        `or narrow with real tool names (for example: ${childToolNamesSample(filtered.availableNames)}).`,
      agent: requestedType,
      cid: debugCorrelationId,
      durationMs: 0,
      maxTurns: requestedMaxTurns,
      taskId: 'no-tools-refused',
    };
  }

  const hasNoTools = childTools.length === 0;
  const budgetPrompt = runInBackground && completionDelivery === 'supplement' && requestedBudgetMinutes
    ? `\n\n[Research time budget: ${requestedBudgetMinutes} minutes]\nReturn the best currently verified evidence within this budget. Do not wait for more sources or extend the research; state remaining uncertainty in the final message.`
    : '';
  const childPrompt = (hasNoTools
    ? `${prompt}\n\nNo tools are available; if a request requires reading files or executing commands, report that as unavailable rather than guessing.`
    : prompt) + budgetPrompt + cwdNotice;

  debug.log('agent.spawn', 'dispatch', {
    cid: debugCorrelationId,
    requestedType,
    resolvedAgent: definition.name,
    description: description.slice(0, 80),
    promptChars: childPrompt.length,
    model: definition.model || '(inherit)',
    maxTurns: requestedMaxTurns,
    ...(runInBackground ? { completionDelivery, ...(requestedBudgetMinutes ? { researchBudgetMinutes: requestedBudgetMinutes } : {}) } : {}),
    tools: childTools.map(t => t.name),
    noTools: hasNoTools,
  });

  // The built-in general-purpose definition's standard CLI allowlist is
  // replaced only for TUI callers that explicitly opt into the already
  // policy-filtered TUI catalog. MCP/CLI and user/project definitions keep
  // their own allowlists.
  const isBuiltinGeneralPurposeDefault = definition.name === 'general-purpose'
    && definition.source === 'builtin'
    && definition.tools?.length === BUILTIN_GENERAL_PURPOSE_DEFAULT_TOOLS.length
    && BUILTIN_GENERAL_PURPOSE_DEFAULT_TOOLS.every((name, index) => definition.tools?.[index] === name);
  const spawnDefinition = opts.inheritGeneralPurposeToolCatalog === true && isBuiltinGeneralPurposeDefault
    ? { ...definition, tools: childTools.map(tool => tool.name) }
    : isBuiltinGeneralPurposeDefault && childTools.some(tool => tool.name === 'Agent') && !opts.parentTaskId
    ? { ...definition, tools: [...BUILTIN_GENERAL_PURPOSE_DEFAULT_TOOLS, 'Agent'] }
    : definition;

  const startedAt = Date.now();
  let spawnedTaskId: string | undefined;
  const progress = new NoProgressGuard(debugCorrelationId);
  const dispatchChildTool = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
    opts.signal?.throwIfAborted();
    if (name === 'Agent' && !opts.exactToolCatalog) {
      debug.log('agent.spawn', 'nested-request', { parentTaskId: spawnedTaskId, description: args.description });
      if (!spawnedTaskId) throw new Error('Agent task is not registered');
      return dispatchAgent(args, {
        parentTaskId: spawnedTaskId,
        parentSessionId: opts.parentSessionId,
        parentCorrelationId: debugCorrelationId,
        hostTools: childTools,
        dispatchTool: childDispatchTool,
        buildChildToolCatalog: opts.buildChildToolCatalog,
        inheritGeneralPurposeToolCatalog: opts.inheritGeneralPurposeToolCatalog,
        resolveAgentDef: opts.resolveAgentDef,
        provider: opts.provider,
        signal: opts.signal,
        cwd: childCwd,
        ...(opts.workerBridge ? { workerBridge: opts.workerBridge } : {}),
        ...(spawnedTaskId ? { parentTurnId: spawnedTaskId } : {}),
      });
    }
    if (!childDispatchTool) throw new Error(`No dispatcher for ${name}`);
    // 넓은 검색 계수기는 캡슐마다 따로(부모와 공유하지 않는다).
    const dispatchInChild = childDispatchTool;
    return progress.run(name, args, () => runInSearchLoopScope(`capsule:${spawnedTaskId ?? debugCorrelationId}`, () => dispatchInChild(name, args)),
      () => { if (spawnedTaskId) globalAgentRegistry.abort(spawnedTaskId); });
  };
  // A timed-out admission must not start work after its owner has moved on.
  opts.signal?.throwIfAborted();
  const handle = globalAgentRegistry.spawn({
    definition: ['easy', 'medium', 'heavy'].includes(String(args.difficulty))
      ? { ...spawnDefinition, effort: args.difficulty === 'easy' ? 'low' : args.difficulty === 'medium' ? 'medium' : 'high' }
      : spawnDefinition,
    ...(heavyTests ? { heavyMake: { testFiles: heavyTests } } : {}),
    prompt: childPrompt,
    ...(queuedTaskId ? { queuedTaskId } : {}),
    ...(opts.parentSessionId ? { parentSessionId: opts.parentSessionId } : {}),
    ...(opts.parentTaskId ? { parentTaskId: opts.parentTaskId } : {}),
    label: spawnName ?? description,   // PFC-S1 P1: explicit `name`
                          // wins, else fall back to the task label
                          // (kept for existing callers).
    tools: childTools,
    dispatchTool: dispatchChildTool,
    exactToolCatalog: opts.exactToolCatalog,
    onActivity: opts.onChildProgress,
    onVisibleText: opts.onVisibleText,
    provider: opts.provider,
    ...(opts.previousMakers ? { previousMakers: opts.previousMakers } : {}),
    brainWorld: opts.brainWorld,
    maxTurns: requestedMaxTurns,
    // P5.1: stamp the correlation ID on the registry task so the
    // display surface + debug pane can link back to debug.log
    // payloads for this exact spawn. parentCorrelationId comes from
    // the caller (skill-runner) when this agent was dispatched by
    // another agent's tool loop — lets the roster render a tree.
    correlationId: debugCorrelationId,
    ...(opts.parentCorrelationId ? { parentCorrelationId: opts.parentCorrelationId } : {}),
    // PFC-S1 P1: team / cwd / background are carried on the task so
    // roster + task-notification (P2) + SendMessage (P4) can read
    // them without re-threading through AgentToolArgs.
    ...(teamName ? { teamName } : {}),
    ...(childCwd ? { cwd: childCwd } : {}),
    ...(runInBackground ? { background: true } : {}),
    ...(runInBackground ? { completionDelivery } : {}),
  });
  spawnedTaskId = handle.task.id;
  opts.lifecycle?.started(handle.task.id);

  // AGENT-AS-WORKER (WORKER-UNIFY §6-5): register every Agent spawn as 1 worker row
  // (inline-agent foreground / pane-agent background with els child tab) and mirror
  // tool/output/completion lifecycle into canonical contract events.
  if (workerBridge) {
    const workerParent = opts.parentTurnId ?? opts.parentTaskId ?? opts.parentCorrelationId ?? debugCorrelationId;
    const workerGroup = opts.parentSessionId ?? debugCorrelationId;
    try { workerBridge.spawnWorker(
      {
        workerId: handle.task.id,
        kind: runInBackground ? 'pane-agent' : 'inline-agent',
        goal: spawnName ?? description,
        parent: workerParent,
        fanout: workerGroup,
        owner: opts.parentSessionId ?? opts.parentTaskId ?? null,
        budget: JSON.stringify({
          maxTurns: requestedMaxTurns,
          ...(definition.model ? { tier: definition.model, model: definition.model } : {}),
          ...(opts.provider?.name ? { provider: opts.provider.name } : {}),
        }),
        isolation: appliedIsolation ?? (runInBackground ? 'isolated-session' : 'inline-isolated'),
        background: runInBackground,
        eventId: debugCorrelationId,
      },
      () => {
        globalAgentRegistry.abort(handle.task.id);
      },
    ); } catch (error) {
      debug.log('agent', 'worker-registry.spawn-failed', { taskId: handle.task.id, error: error instanceof Error ? error.message : String(error) });
      workerBridge = null;
    }
  }
  if (workerBridge) {
    const bridge = workerBridge;
    const workerDoneSub = globalAgentRegistry.onTaskDone((doneTask) => {
      if (!doneTask || doneTask.id !== handle.task.id) return;
      workerDoneSub.dispose();
      try {
        if (doneTask.result) {
          bridge.recordOutputEvent(
            handle.task.id,
            doneTask.result,
            doneTask.state === 'done' ? 'stdout' : 'stderr',
          );
        }
        const termState = doneTask.state === 'done' || doneTask.state === 'error' || doneTask.state === 'aborted'
          ? doneTask.state
          : 'error';
        bridge.recordCompletion(handle.task.id, {
          state: termState,
          ...(doneTask.result !== undefined ? { summary: doneTask.result } : {}),
          ...(doneTask.error !== undefined ? { error: doneTask.error } : {}),
        });
      } catch { /* a missed end write ages the row stale (heartbeat_stale_min) — it never holds the parent forever */ }
    });
  }

  // Terminal release for this dispatch's reserved fan-out slot: the
  // registry fires this exactly once per task when it reaches a
  // terminal state (done/error/aborted); until then the slot counts as
  // occupied against this session's ceiling above.
  if (fanoutSession !== undefined) {
    const fanoutSlotSession = fanoutSession;
    const fanoutSlotSubscription = globalAgentRegistry.onTaskDone((task) => {
      if (!task || task.id !== handle.task.id) return;
      fanoutSlotSubscription.dispose();
      releaseBackgroundFanoutSlot(fanoutSlotSession);
    });
    fanoutSession = undefined;  // the terminal subscription owns the release now
  }
  // Forward parent abort to the spawned task. The registry owns the
  // child's controller; we just chain ours into it.
  if (opts.signal) {
    if (opts.signal.aborted) globalAgentRegistry.abort(handle.task.id);
    else opts.signal.addEventListener(
      'abort',
      () => globalAgentRegistry.abort(handle.task.id),
      { once: true },
    );
  }

  if (runInBackground) {
    emitTurnLife('turn-life:capsule-detached', {
      capsuleId: handle.task.id, eventId: randomUUID(), correlationId: debugCorrelationId,
      ...(opts.parentSessionId ? { sessionId: opts.parentSessionId } : {}),
    });
  }

  // PFC-S1 P1: background spawn — kick the event stream off-thread
  // and return a stub result immediately. The drain still advances
  // the task state (running → done/error/aborted); completion is
  // surfaced to the parent via task-notification (P2). We drain into
  // a no-op here; P2 will wrap this with registry.onTaskDone.
  if (runInBackground) {
    debug.log('agent.spawn', 'background', {
      cid: debugCorrelationId,
      agent: definition.name,
      taskId: handle.task.id,
      ...(childCwd ? { cwd: childCwd } : {}),
      ...(appliedIsolation ? { isolation: appliedIsolation } : {}),
      ...(teamName ? { teamName } : {}),
    });
    void (async () => {
      try {
        // A capsule publishes only the tool name and ordinal, never arguments
        // or output. The bridge can fold these into a single progress line.
        let toolCount = 0;
        for await (const ev of handle.events) {
          if (ev.type === 'tool_call') {
            toolCount++;
            debug.log('turn-life', 'capsule-tool-start', { capsuleId: handle.task.id, callIdx: toolCount, tool: ev.name });
            globalAgentRegistry.emitToolCall({ agentId: handle.task.id, correlationId: debugCorrelationId,
              callIdx: toolCount, tool: ev.name, args: {}, phase: 'start', ts: Date.now() });
            try { workerBridge?.recordToolEvent(handle.task.id, { name: ev.name, phase: 'start' }); } catch { /* registry write miss never breaks the child */ }
          } else if (ev.type === 'tool_result') {
            try { workerBridge?.recordToolEvent(handle.task.id, { name: ev.name, phase: 'end', ok: true }); } catch { /* registry write miss never breaks the child */ }
          }
        }
        // ⭐ A0 (#7333) — the drain used to succeed with NO log at all, so a
        // backgrounded spawn NEVER produced an `agent.done` record. Terminal
        // state did exist, but only on a DIFFERENT category
        // (`agent.task-routing/auto-foreground-on-completion`), so anyone
        // counting this axis as `dispatch − finish` scored every background
        // spawn as "unaccounted". Measured 2026-08-23: dispatch 15 = finish 10
        // + background 4 + 1 genuinely unpaired — i.e. 4 of the 5 apparent
        // gaps were this hole. Emitting the terminal event on the SAME axis
        // makes the obvious ruler the correct one.
        debug.log('agent.done', 'background-finish', {
          cid: debugCorrelationId,
          agent: definition.name,
          taskId: handle.task.id,
          taskState: handle.task.state,
          durationMs: Date.now() - startedAt,
        });
      } catch (err: any) {
        debug.log('agent.error', 'background-drain', {
          cid: debugCorrelationId,
          agent: definition.name,
          message: err?.message || String(err),
        }, { level: 'error' });
      }
    })();
    return {
      output: `(running in background — taskId=${handle.task.id})`,
      agent: definition.name,
      cid: debugCorrelationId,
      durationMs: 0,
      maxTurns: requestedMaxTurns,
      taskId: handle.task.id,
      background: true,
      ...(childCwd ? { cwd: childCwd } : {}),
      ...(appliedIsolation ? { isolation: appliedIsolation } : {}),
    };
  }

  const foreground = (async (): Promise<AgentToolResult> => {
  // Per-tool-call mirror so /debug tail shows the worker's activity
  // inline. Done by intercepting the event stream — collectAgentText
  // is too coarse for this, so we drain manually.
  let output = '';
  let toolCalls = 0;
  // P5.2: remember tool_call start times keyed by tool-call id so
  // tool_result events can compute durationMs. Small map cleared on
  // per-call resolution; bounded by concurrency inside one agent.
  const pendingToolStarts = new Map<string, { idx: number; startedAt: number; tool: string; args: Record<string, unknown> }>();
  try {
    for await (const ev of handle.events) {
      if (ev.type === 'text') {
        output += ev.delta;
        try { opts.onChildText?.(ev.delta); } catch { /* observation must not alter the child */ }
      } else if (ev.type === 'tool_call') {
        toolCalls++;
        debug.log('agent.tool', 'call', {
          cid: debugCorrelationId,
          agent: definition.name,
          tool: ev.name,
          callIdx: toolCalls,
        });
        try { workerBridge?.recordToolEvent(handle.task.id, { name: ev.name, phase: 'start' }); } catch { /* registry write miss never breaks the child */ }
        // Forward to the parent's log-pane renderer so the sub-agent's
        // tool activity appears nested under the `⏺ Agent(...)` header.
        // The callback is callback-tolerant: any exception in the
        // renderer must not kill the sub-agent run.
        if (opts.onChildToolCall) {
          try {
            opts.onChildToolCall({ name: ev.name, args: ev.args, callIdx: toolCalls });
          } catch (err: any) {
            debug.log('agent.tool', 'onChildToolCall.error', {
              cid: debugCorrelationId,
              message: err?.message || String(err),
            }, { level: 'error' });
          }
        }
        // P5.2: detail-level tool-call event for the timeline pane.
        // Gated on isDetailEnabled so trail/normal pay zero cost.
        if (debug.isDetailEnabled()) {
          const startedAt = Date.now();
          pendingToolStarts.set(ev.id, { idx: toolCalls, startedAt, tool: ev.name, args: ev.args });
          globalAgentRegistry.emitToolCall({
            agentId: handle.task.id,
            correlationId: debugCorrelationId,
            callIdx: toolCalls,
            tool: ev.name,
            args: ev.args,
            phase: 'start',
            ts: startedAt,
          });
        }
      } else if (ev.type === 'tool_result') {
        try { workerBridge?.recordToolEvent(handle.task.id, { name: ev.name, phase: 'end', ok: true }); } catch { /* registry write miss never breaks the child */ }
        // P5.2: pair with the 'start' to compute durationMs. Only
        // fires when detail level saw the start, so trail/normal
        // remain zero-cost. Also captures a size-bounded stringified
        // result so the timeline can show a preview without carrying
        // MB of tool output per event.
        if (debug.isDetailEnabled()) {
          const start = pendingToolStarts.get(ev.id);
          if (start) {
            pendingToolStarts.delete(ev.id);
            const now = Date.now();
            let resultStr: string;
            try {
              resultStr = typeof ev.result === 'string'
                ? ev.result
                : JSON.stringify(ev.result);
            } catch {
              resultStr = String(ev.result);
            }
            if (resultStr.length > 1024) resultStr = resultStr.slice(0, 1024) + `…(+${resultStr.length - 1024}c)`;
            globalAgentRegistry.emitToolCall({
              agentId: handle.task.id,
              correlationId: debugCorrelationId,
              callIdx: start.idx,
              tool: start.tool,
              args: start.args,
              phase: 'result',
              result: resultStr,
              durationMs: now - start.startedAt,
              ts: now,
            });
          }
        }
      } else if (ev.type === 'done') {
        output = ev.text;
        break;
      } else if (ev.type === 'error') {
        debug.log('agent.error', 'failed', {
          cid: debugCorrelationId,
          agent: definition.name,
          message: ev.message,
          durationMs: Date.now() - startedAt,
        }, { level: 'error' });
        throw new Error(`Agent[${definition.name}]: ${ev.message}`);
      } else if (ev.type === 'status' && ev.stage === 'aborted') {
        debug.log('agent.error', 'aborted', {
          cid: debugCorrelationId,
          agent: definition.name,
          durationMs: Date.now() - startedAt,
        }, { level: 'error' });
        throw new Error(`Agent[${definition.name}]: aborted`);
      }
    }
  } catch (err: any) {
    if (!handle.task.error) {
      handle.task.error = err?.message || String(err);
    }
    throw err;
  }

  const durationMs = Date.now() - startedAt;
  debug.log('agent.done', 'finish', {
    cid: debugCorrelationId,
    agent: definition.name,
    durationMs,
    outputChars: output.length,
    toolCalls,
    taskState: handle.task.state,
  });

  // Phase F1c: notify the caller so it can emit the Done summary
  // line (`  ⎿ Done (N tool uses · X tokens · Ys)`) in the log pane.
  // Fires after the final output is settled so outputChars reflects
  // the real deliverable. onDone is best-effort — renderer errors
  // are swallowed like onChildToolCall so the caller's await resolves.
  if (opts.onDone) {
    try {
      opts.onDone({
        toolCount: toolCalls,
        durationMs,
        outputChars: output.length,
        promptChars: prompt.length,
      });
    } catch (err: any) {
      debug.log('agent.done', 'onDone.error', {
        cid: debugCorrelationId,
        message: err?.message || String(err),
      }, { level: 'error' });
    }
  }

  // PLAN §4.5 (Arc 2.1) — append a `<subagent-signal>` block to the
  // tool_result text when the child's final message contains
  // recognisable file/test/error signals. The parent LLM then sees
  // the digest in canonical positions and doesn't have to re-scan
  // the child's prose to identify the next inspect target. Pass-
  // through when the heuristic extracts nothing.
  const enrichedOutput = enhanceAgentResultWithSeed(output);

  return {
    output: enrichedOutput,
    agent: definition.name,
    cid: debugCorrelationId,
    durationMs,
    maxTurns: requestedMaxTurns,
    taskId: handle.task.id,
    ...(handle.task.answeredBy?.length ? { answeredBy: handle.task.answeredBy } : {}),
    ...(childCwd ? { cwd: childCwd } : {}),
    ...(appliedIsolation ? { isolation: appliedIsolation } : {}),
  };
  })();
  if (opts.awaitResult === true) return await foreground;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // SHELL-CLOCK-ONE — the Agent detach clock is the contract budget (graphs/policies/background-budget.yaml `budget_ms.default`).
  const detached = new Promise<AgentToolResult>(resolve => {
    timer = setTimeout(() => {
      globalAgentRegistry.markBackground(handle.task.id);
      try { workerBridge?.promoteToBackgroundTab(handle.task.id); } catch { /* registry write miss never breaks the child */ }
      emitTurnLife('turn-life:capsule-detached', {
        capsuleId: handle.task.id, eventId: randomUUID(), correlationId: debugCorrelationId,
        reason: 'capsule-sync-cap', syncCapMs: CAPSULE_SYNC_CAP_MS,
        ...(opts.parentSessionId ? { sessionId: opts.parentSessionId } : {}),
      });
      resolve({
        output: `(running in background — taskId=${handle.task.id})`,
        agent: definition.name, cid: debugCorrelationId,
        durationMs: Date.now() - startedAt, maxTurns: requestedMaxTurns,
        taskId: handle.task.id, background: true,
        ...(childCwd ? { cwd: childCwd } : {}),
        ...(appliedIsolation ? { isolation: appliedIsolation } : {}),
      });
    }, Math.max(0, CAPSULE_SYNC_CAP_MS - (Date.now() - dispatchStartedAt)));
  });
  try {
    return await Promise.race([foreground, detached]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  } finally {
    // The registered task owns its slot after the handoff above. Every
    // pre-registration throw leaves fanoutSession set and releases it here.
    releaseReservedFanoutSlot();
  }
}

// ── SUBAGENT-TOOLS-EMPTY: per-spawn tool filter (pure) ──────────────────────────────────────

export interface SpawnToolFilterResult<T extends { name: string }> {
  tools: T[];
  available: number;
  availableNames: string[];
  applied: boolean;
  allowSize?: number;
  denySize?: number;
  unknownAllow: string[];
  unknownDeny: string[];
  /** allow 를 통째로 무시했다 — 이유(빈 배열 · 아는 이름 없음 · 모델이 넘긴 allow 는 기본 무시). */
  allowIgnored?: 'empty' | 'no-known-names' | 'model-allow-ignored';
}

/** 모델이 넘긴 tool_filter.allow 로 좁히는가 — 사람이 명시할 때만(기본 false). */
export function subagentHonorsModelAllow(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|on)$/i.test((env.ELANOUS_SUBAGENT_HONOR_ALLOW ?? '').trim());
}

/** 기본 = 전부 상속 · deny = 아는 이름 빼기 · allow 는 `honorAllow` 일 때만 아는 이름으로 좁히기(없으면 무시). 넓히지는 못한다. */
export function applySpawnToolFilter<T extends { name: string }>(
  tools: readonly T[],
  rawFilter: unknown,
  opts: { honorAllow?: boolean } = {},
): SpawnToolFilterResult<T> {
  const available = tools.length;
  const availableNames = tools.map((t) => t.name);
  const known = new Set(availableNames);
  const filter = rawFilter && typeof rawFilter === 'object' && !Array.isArray(rawFilter)
    ? rawFilter as { allow?: unknown; deny?: unknown }
    : undefined;
  if (!filter) return { tools: [...tools], available, availableNames, applied: false, unknownAllow: [], unknownDeny: [] };
  const names = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string' && n.trim() !== '') : null);
  const allowRaw = names(filter.allow);
  const denyRaw = names(filter.deny);
  const unknownAllow = (allowRaw ?? []).filter((n) => !known.has(n));
  const unknownDeny = (denyRaw ?? []).filter((n) => !known.has(n));
  const allowKnown = (allowRaw ?? []).filter((n) => known.has(n));
  let allowIgnored: SpawnToolFilterResult<T>['allowIgnored'];
  let allow: Set<string> | null = null;
  if (allowRaw) {
    if (allowRaw.length === 0) allowIgnored = 'empty';
    else if (!opts.honorAllow) allowIgnored = 'model-allow-ignored';
    else if (allowKnown.length === 0) allowIgnored = 'no-known-names';
    else allow = new Set(allowKnown);
  }
  const deny = new Set(denyBothShells(denyRaw ?? []).filter((n) => known.has(n)));
  const kept = tools.filter((t) => !deny.has(t.name) && (!allow || allow.has(t.name)));
  return {
    tools: kept, available, availableNames, applied: true,
    ...(allowRaw ? { allowSize: allowRaw.length } : {}),
    ...(denyRaw ? { denySize: denyRaw.length } : {}),
    unknownAllow, unknownDeny,
    ...(allowIgnored ? { allowIgnored } : {}),
  };
}

function childToolNamesSample(names: readonly string[]): string {
  const preferred = ['Read', 'Grep', 'Glob', 'RunShell', 'Write', 'Edit'].filter((n) => names.includes(n));
  return (preferred.length ? preferred : names.slice(0, 6)).join(', ');
}

