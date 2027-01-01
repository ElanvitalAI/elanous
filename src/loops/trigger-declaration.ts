import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { LineCounter, parse as parseYaml, parseDocument } from 'yaml';
import { readDefinitionYaml } from '../definitions/yaml.js';
import { detectorOwner } from '../kit/supervisor-index/detector-owner.js';
import { parsePredicate, parseWhen, type Predicate } from './trigger-conditions.js';
import { triggerDeclDefaults } from './trigger-declaration-policy.js';
import { stableTriggerFile } from './trigger-install-paths.js';

export type GoalDecl =
  | { kind: 'file-mtime'; path: string }
  | { kind: 'world-sweep-proof'; path: string }
  | { kind: 'elan-canary-done'; path: string }
  | { kind: 'ledger-line'; path: string; contains: string };

export type LegacyDecl =
  | { kind: 'schedule'; id: string }
  | { kind: 'marker'; path: string };

/**
 * Condition trigger: fire when `predicate` holds with a key not fired before (edge + dedupe), at most once per
 * `cooldownMin`. `maxWaitMin` (relative to the last fire) or `maxWaitAt` (absolute, e.g. a release cutAt) is the
 * fallback clock: when it passes with the predicate still false, `onMaxWait` decides — `fire` runs the graph once
 * (bulletin «30 min max»), `card` tells the owner once and does NOT run it (release cut without notes is never silent).
 */
export interface ConditionDecl {
  predicate: Predicate;
  edgeRecheckMin?: number;
  expiresAt?: string;
  cooldownMin: number;
  cooldownFile?: string;
  cooldownExemptInput?: string;
  coalescePending?: boolean;
  /** Words of a refusal that only a new request can answer: a run that ends with one is not tried again. */
  refusedAs?: string[];
  maxWaitMin?: number;
  maxWaitAt?: string;
  onMaxWait: 'fire' | 'card';
}

export interface TriggerDecl {
  graphId: string;
  file: string;
  owner: string;
  /**
   * KPI-OWNERS (대표 11-29 16:2x · D18): the loop agent accountable for what this detector sees — the graph's one `supervisors:`
   * primary (`loop:<agent>@N`), or the agent itself for a `from_agent` shim. Absent = nobody owns it: the register door refuses
   * it (src/loops/trigger-cli.ts · `detectorOwnerRefusal`) and the tick lists it as an anomaly. `owner` stays the seat that
   * receives the registry's exception card.
   */
  supervisor?: string;
  /** Identity of the registered loop-agent instance when the graph is its tick shim. */
  loopAgent?: string;
  /** Exactly one of cron / condition. */
  cron?: string;
  period?: { file: string; minutes: number } | { hoursKey: string; hours: number };
  condition?: ConditionDecl;
  timeZone?: string;
  memoLiveness?: readonly { path: string; freshMin: number }[];
  goal: GoalDecl;
  /** Minutes after dispatch by which the goal must hold, else the window counts as failed. */
  goalDeadlineMin: number;
  maxAttempts: number;
  cadencePolicy?: string;
  /** Backoff before attempt k+1 (seconds), indexed by k-1; the last value repeats. */
  backoffSec: number[];
  legacy?: LegacyDecl;
  /** Goal-verified shadow windows before cutover (default 0 = live from the first tick). */
  cutoverAfter: number;
  /** A due window older than this is not fired (restart catch-up fires only the latest window). */
  staleAfterMin: number;
  /**
   * Triggers this graph took over (LOOP-AUDIT-APPLY 11-26): registering this declaration retires each listed graph id
   * (stage `retired` — never ticked, not shown under «⏱ triggers (M)»). Its yaml is deleted in the same change, so
   * `register` without files cannot bring it back; the legacy path (marker / schedule) stays as it is.
   */
  absorbs?: string[];
  /**
   * HOST-SCHEDULE-INTERNAL: whose job this is. Absent = `hq` (the default — runs only on the host that holds the HQ lease,
   * decided once per tick through `TriggerTickDeps.hqGate`). `host` = local upkeep every host does for itself (tmp gc ·
   * worktree hygiene · lease heartbeat) — runs on every host whatever the lease says. Only `host` is written into the
   * declaration so every existing declaration keeps its sha.
   */
  scope?: 'host';
  /**
   * TWO-TIER-CLOCK-REFLEX-THINK (대표 12-09 19:2x): which clock this run belongs to. `reflex` = the sense clock (deterministic ·
   * LLM 0 · bounded) — admitted in run_concurrency.reflex_lane, never against hq_max. Absent = `think` (the deliberate clock ·
   * hq_max ⊕ the supervisor reserve). Only `reflex` is written so every other declaration keeps its sha.
   */
  lane?: 'reflex';
  group?: string;
  /**
   * OPS-SCRIPTS-TO-GRAPHS: the graph's `ops:` header (src/kit/ops-work) — the ops work ledger row: owner (a liaison-map actor) ·
   * purpose · the old scripts it replaces · expiry · the optional ARG supervisor. Written only when the graph has the header, so
   * every existing declaration keeps its sha. `eln loop trigger list --owner <A>` filters on it.
   */
  ops?: { owner: string; purpose: string; replaces: string[]; expires?: string; supervisor?: string };
}

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function sha(text: string): string { return new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16); }
export function triggerDeclSha(decl: TriggerDecl): string { return sha(JSON.stringify(decl)); }

function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** Shipped trigger files, including previously registered graphs whose headers no longer parse. */
export function shippedTriggerFiles(root: string, registeredPaths: ReadonlySet<string> = new Set()): string[] {
  const graphs = join(root, 'graphs');
  return readdirSync(graphs, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.ya?ml$/.test(entry.name))
    .flatMap(entry => {
      const path = join(entry.parentPath, entry.name);
      if (entry.parentPath === join(graphs, 'triggers')) {
        return entry.name === 'recipes.yaml' || entry.name.endsWith('.rhythm.yaml') ? [] : [relative(root, path)];
      }
      try {
        const doc = parseDocument(readFileSync(path, 'utf8'), { uniqueKeys: true });
        // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB (12-17): an events-only `loop.trigger` (autopsy-subscriber · train-manager [manual] …) is an
        // event-door subscriber (`eln graph event`), not a cron/condition registry row — selecting it made every rail re-register
        // refuse 29 such graphs («needs exactly one of cron | condition») and exit 1. A registered file is always re-read (its drift shows).
        const schedulable = doc.hasIn(['loop', 'trigger', 'cron']) || doc.hasIn(['loop', 'trigger', 'condition']);
        return schedulable || registeredPaths.has(path) || (doc.errors.length && registeredPaths.has(path)) ? [relative(root, path)] : [];
      } catch {
        return [relative(root, path)];
      }
    }).sort();
}

/** Read a trigger file's header fields without lowering a Weave body; falls back to full `readDefinitionYaml` when needed. */
export function readTriggerHeaderYaml(path: string): ReturnType<typeof readDefinitionYaml> {
  const source = readFileSync(path, 'utf8');
  const lines = new LineCounter();
  const doc = parseDocument(source, { lineCounter: lines, uniqueKeys: true });
  if (doc.errors.length === 0 && doc.get('apiVersion') === 'elanous.dev/graph/v2') {
    const id = doc.getIn(['graph', 'id']);
    if (typeof id === 'string' && doc.has('loop')) {
      doc.set('graph_id', id);
      return { source, lines, doc };
    }
    return readDefinitionYaml(path);
  }
  return { source, lines, doc };
}

/** Use a source hash when invalid YAML cannot produce a normalized declaration hash. */
export function triggerSourceIdentity(source: ReturnType<typeof readDefinitionYaml>): { graphId?: string; declaredSha: string } {
  const id = source.doc.get('graph_id');
  return { ...(typeof id === 'string' && SAFE_ID.test(id) ? { graphId: id } : {}), declaredSha: sha(source.source) };
}

/** Read the trigger declaration from a graph's `loop:` header. Throws when a field the engine needs is missing. */
export function readTriggerDecl(file: string, root: string, source?: ReturnType<typeof readDefinitionYaml>): TriggerDecl {
  const path = resolve(root, file);
  // Trigger declarations include legacy graph forms, so share YAML syntax loading but
  // leave graph/trigger validation to the existing consumer rather than template lint.
  const parsed = (source ?? readDefinitionYaml(path)).doc;
  if (parsed.errors.length) throw parsed.errors[0];
  const doc = parsed.toJS() as Record<string, unknown> | null;
  if (!doc || typeof doc.graph_id !== 'string' || !SAFE_ID.test(doc.graph_id)) throw new Error(`trigger graph has no safe graph_id: ${file}`);
  let loop = (doc.loop ?? {}) as Record<string, unknown>;
  // YAML-SUPERVISORS-RUNTIME: a loop-agent shim (`loop: { from_agent: <id> }`) has no trigger of its own — the agent's
  // agent.yaml `wake:` block is the one definition (src/loop-agent/v3/agent-trigger.ts). A shim that also carries
  // loop.trigger is two definitions → refused.
  const loopAgent = typeof loop.from_agent === 'string' ? loop.from_agent : undefined;
  if (loopAgent !== undefined) {
    if (loop.trigger !== undefined) throw new Error(`trigger ${doc.graph_id}: a from_agent shim must not declare loop.trigger (the wake lives only in agent.yaml)`);
    const { agentTriggerLoop } = require('../loop-agent/v3/agent-trigger.js') as typeof import('../loop-agent/v3/agent-trigger.js');
    loop = agentTriggerLoop(path, loopAgent);
  }
  const trigger = (loop.trigger ?? {}) as Record<string, unknown>;
  const goal = loop.goal as Record<string, unknown> | undefined;
  const failure = (loop.failure ?? {}) as Record<string, unknown>;
  if (loop.cadence_policy !== undefined) {
    if (typeof loop.cadence_policy !== 'string' || !loop.cadence_policy.trim())
      throw new Error(`trigger ${doc.graph_id}: loop.cadence_policy must be a policy path`);
    const policy = parseYaml(readFileSync(resolve(root, loop.cadence_policy), 'utf8'));
    if (!policy || typeof policy.stallMinutes !== 'number' || !Number.isFinite(policy.stallMinutes) || policy.stallMinutes <= 0
      || !Number.isSafeInteger(policy.maxRestarts) || policy.maxRestarts < 0
      || typeof policy.owner !== 'string' || !policy.owner.trim())
      throw new Error(`trigger ${doc.graph_id}: invalid cadence policy ${loop.cadence_policy}`);
    loop.owner = policy.owner.trim();
    failure.goal_deadline_min = policy.stallMinutes;
    // maxAttempts counts the initial dispatch as well as the permitted restarts.
    failure.max_attempts = 1 + policy.maxRestarts;
  }
  const legacy = loop.legacy as Record<string, unknown> | undefined;
  let period: TriggerDecl['period'];
  if (trigger.period_key !== undefined) {
    const match = typeof trigger.period_key === 'string' && /^([a-z0-9-]+[.]yaml)#period_(min|hours)$/u.exec(trigger.period_key);
    if (!match || trigger.cron !== '* * * * *') throw Error('period_key requires a minute clock and a policy period');
    const file = match[1]!;
    const policy = parseYaml(readFileSync(join(root, 'graphs/policies', file), 'utf8'));
    if (match[2] === 'hours') {
      const hours = policy.period_hours;
      if (!Number.isSafeInteger(hours) || hours < 1 || 24 % hours) throw Error('Hourly trigger period must divide a day');
      period = { hoursKey: String(trigger.period_key), hours };
    } else {
      const minutes = policy.period_min;
      if (!Number.isSafeInteger(minutes)) throw Error('Invalid policy period_min');
      period = { file, minutes };
    }
  }
  const hasCron = typeof trigger.cron === 'string';
  if (hasCron === (trigger.condition !== undefined)) throw new Error(`trigger ${doc.graph_id}: loop.trigger needs exactly one of cron | condition`);
  if (hasCron && (trigger.cron as string).trim().split(/\s+/).length !== 5) throw new Error(`trigger ${doc.graph_id}: loop.trigger.cron must be a 5-field cron`);
  let condition: ConditionDecl | undefined;
  if (!hasCron) {
    const c = trigger.condition as Record<string, unknown>;
    if (!c || typeof c !== 'object') throw new Error(`trigger ${doc.graph_id}: loop.trigger.condition must be an object`);
    if (c.on_max_wait !== undefined && c.on_max_wait !== 'fire' && c.on_max_wait !== 'card') throw new Error(`trigger ${doc.graph_id}: on_max_wait must be fire|card`);
    if (c.max_wait_at !== undefined && (typeof c.max_wait_at !== 'string' || Number.isNaN(Date.parse(c.max_wait_at)))) throw new Error(`trigger ${doc.graph_id}: max_wait_at must be an ISO time`);
    if (c.recheck !== undefined && (typeof c.recheck !== 'number' || !Number.isFinite(c.recheck) || c.recheck <= 0)) throw new Error(`trigger ${doc.graph_id}: condition.recheck must be positive minutes`);
    if (c.expires !== undefined && (typeof c.expires !== 'string' || !/(?:Z|[+-]\d\d:\d\d)$/u.test(c.expires) || Number.isNaN(Date.parse(c.expires)))) throw new Error(`trigger ${doc.graph_id}: condition.expires must be a zoned ISO time`);
    if ((c.recheck !== undefined || c.expires !== undefined) && c.when === undefined) throw new Error(`trigger ${doc.graph_id}: recheck and expires require when`);
    if ((c.predicate === undefined) === (c.when === undefined)) throw new Error(`trigger ${doc.graph_id}: condition needs exactly one of predicate | when`);
    // RECHECK-DEFAULT-ONLY-EXPLICIT: a default recheck (5m) on every `when` condition throttled the evaluation so a compound
    // multi-edge trigger (release-traffic: reserve edge → publish edge → restore) never saw its later edges — a new branch key
    // must be evaluated on the next tick. `recheck` stays opt-in: only an explicitly declared recheck throttles (#40956).
    condition = { ...(c.recheck !== undefined ? { edgeRecheckMin: c.recheck as number } : {}), ...(typeof c.expires === 'string' ? { expiresAt: c.expires } : {}), predicate: c.when !== undefined ? parseWhen(c.when, `trigger ${doc.graph_id}: condition.when`) : parsePredicate(c.predicate, `trigger ${doc.graph_id}: condition.predicate`), cooldownMin: num(c.cooldown_min, 0),
      ...(typeof c.cooldown_file === 'string' && c.cooldown_file ? { cooldownFile: c.cooldown_file } : {}),
      ...(typeof c.cooldown_exempt_input === 'string' && c.cooldown_exempt_input ? { cooldownExemptInput: c.cooldown_exempt_input } : {}),
      ...(c.coalesce_pending === true ? { coalescePending: true } : {}),
      ...(Array.isArray(c.refused_as) && c.refused_as.every(w => typeof w === 'string' && w.trim()) && c.refused_as.length ? { refusedAs: c.refused_as as string[] } : {}),
      ...(typeof c.max_wait_min === 'number' ? { maxWaitMin: num(c.max_wait_min, 0) } : {}),
      ...(typeof c.max_wait_at === 'string' ? { maxWaitAt: c.max_wait_at } : {}),
      onMaxWait: c.on_max_wait === 'card' ? 'card' : 'fire' };
  }
  if (typeof loop.owner !== 'string' || !loop.owner) throw new Error(`trigger ${doc.graph_id}: loop.owner is required (exception cards go there)`);
  if (!goal || (goal.kind !== 'file-mtime' && goal.kind !== 'ledger-line' && goal.kind !== 'world-sweep-proof' && goal.kind !== 'elan-canary-done') || typeof goal.path !== 'string')
    throw new Error(`trigger ${doc.graph_id}: loop.goal {kind: file-mtime|ledger-line|world-sweep-proof|elan-canary-done, path} is required — a trigger without a checkable done-when is refused`);
  if (goal.kind === 'ledger-line' && typeof goal.contains !== 'string') throw new Error(`trigger ${doc.graph_id}: ledger-line goal needs contains`);
  let legacyDecl: LegacyDecl | undefined;
  if (legacy) {
    if (legacy.kind === 'schedule' && typeof legacy.id === 'string') legacyDecl = { kind: 'schedule', id: legacy.id };
    else if (legacy.kind === 'marker' && typeof legacy.path === 'string') legacyDecl = { kind: 'marker', path: legacy.path };
    else throw new Error(`trigger ${doc.graph_id}: loop.legacy must be {kind: schedule, id} or {kind: marker, path}`);
  }
  let absorbs: string[] | undefined;
  if (loop.absorbs !== undefined) {
    if (!Array.isArray(loop.absorbs) || !loop.absorbs.every(id => typeof id === 'string' && SAFE_ID.test(id) && id !== doc.graph_id))
      throw new Error(`trigger ${doc.graph_id}: loop.absorbs must be a list of other graph ids`);
    absorbs = [...new Set(loop.absorbs as string[])].sort();
  }
  if (loop.scope !== undefined && loop.scope !== 'hq' && loop.scope !== 'host') throw new Error(`trigger ${doc.graph_id}: loop.scope must be hq | host`);
  if (loop.lane !== undefined && loop.lane !== 'reflex' && loop.lane !== 'think') throw new Error(`trigger ${doc.graph_id}: loop.lane must be reflex | think`);
  if (loop.group !== undefined && (typeof loop.group !== 'string' || loop.group.split('/').length > 2 || !loop.group.split('/').every(part => SAFE_ID.test(part)))) throw new Error(`trigger ${doc.graph_id}: loop.group must be a safe id`);
  const rawLiveness = trigger.memo_liveness;
  let memoLiveness: TriggerDecl['memoLiveness'];
  if (rawLiveness !== undefined) {
    if (!Array.isArray(rawLiveness) || !rawLiveness.length) throw new Error(`trigger ${doc.graph_id}: memo_liveness needs tick files`);
    memoLiveness = rawLiveness.map((entry: unknown) => {
      const tick = entry as { path?: unknown; fresh_min?: unknown } | null;
      if (typeof tick?.path !== 'string' || !tick.path.startsWith('{stateRoot}/')
        || typeof tick.fresh_min !== 'number' || !Number.isFinite(tick.fresh_min) || tick.fresh_min <= 0)
        throw new Error(`trigger ${doc.graph_id}: memo_liveness needs {path: {stateRoot}/..., fresh_min: positive minutes}`);
      return { path: tick.path, freshMin: tick.fresh_min };
    });
  }
  const own = detectorOwner(doc);
  const defaults = triggerDeclDefaults();
  const backoff = Array.isArray(failure.backoff_sec) && failure.backoff_sec.every(v => typeof v === 'number' && v >= 0)
    ? failure.backoff_sec as number[] : [...defaults.backoffSec];
  return {
    graphId: doc.graph_id, file: stableTriggerFile(file, root), owner: loop.owner, ...(loopAgent ? { loopAgent } : {}), ...('agent' in own ? { supervisor: own.agent } : {}), ...(hasCron ? { cron: (trigger.cron as string).trim() } : { condition: condition! }),
    ...(period ? { period } : {}),
    ...(memoLiveness ? { memoLiveness } : {}),
    ...(typeof trigger.time_zone === 'string' ? { timeZone: trigger.time_zone } : {}),
    goal: goal.kind === 'ledger-line' ? { kind: 'ledger-line', path: goal.path as string, contains: goal.contains as string } : { kind: goal.kind, path: goal.path as string },
    goalDeadlineMin: num(failure.goal_deadline_min, defaults.goalDeadlineMin),
    maxAttempts: Math.max(1, Math.floor(num(failure.max_attempts, defaults.maxAttempts))),
    ...(typeof loop.cadence_policy === 'string' ? { cadencePolicy: loop.cadence_policy } : {}),
    backoffSec: backoff.length ? backoff : [...defaults.backoffSec],
    ...(legacyDecl ? { legacy: legacyDecl } : {}),
    cutoverAfter: Math.max(0, Math.floor(num(loop.cutover_after, defaults.cutoverAfter))),
    staleAfterMin: num(trigger.stale_after_min, defaults.staleAfterMin),
    ...(absorbs?.length ? { absorbs } : {}),
    ...(loop.scope === 'host' ? { scope: 'host' as const } : {}),
    ...(loop.lane === 'reflex' ? { lane: 'reflex' as const } : {}),
    ...(typeof loop.group === 'string' ? { group: loop.group } : {}),
    ...opsOf(doc),
  };
}

/** The `ops:` header as the declaration carries it (absent header = nothing, sha unchanged). */
function opsOf(doc: Record<string, unknown>): Pick<TriggerDecl, 'ops'> {
  const { readOpsHeader } = require('../kit/ops-work/index.js') as typeof import('../kit/ops-work/index.js');
  const { header, problems } = readOpsHeader(doc);
  if (!header) return {};
  if (problems.length) throw new Error(`trigger ${String(doc.graph_id)}: ops header — ${problems.join(' · ')}`);
  return { ops: { owner: header.owner, purpose: header.purpose, replaces: [...header.replaces],
    ...(header.expires ? { expires: header.expires } : {}), ...(header.supervisor ? { supervisor: header.supervisor } : {}) } };
}
