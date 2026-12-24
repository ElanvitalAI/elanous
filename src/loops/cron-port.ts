/**
 * SCHEDULER-CRON-PORT-ALL — unified inventory, condition-trigger porting, and legacy removal
 * across all four legacy cron surfaces:
 *   1. `schedule-job` — `schedules.db` (`eln schedule`) rows
 *   2. `crontab-line` — raw user crontab lines outside `schedules.db`
 *   3. `loop-cron`    — legacy `graphs/*.yaml` declaring direct `loop.trigger.cron`
 *   4. `session-cron` — legacy `TaskStore` scheduled tasks & in-session `/loop` or session crons
 *
 * Policy SSOT: `graphs/policies/cron-port.yaml` (CORE D20/D21 wallclock classes + defaults).
 * Every ported entry lands as a validated `graphs/triggers/<graphId>.yaml` condition trigger
 * (time + event/fact compound `when:`), registers in `graph-trigger-registry.db`, cuts over
 * (legacy disabled first, then stage `live`), removes the legacy execution path (`legacyRemovalRc = 0`),
 * and appends a durable CORE D25 receipt to `<stateRoot>/loops/cron-port-receipts.jsonl`.
 */

import type { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { readGraphFile } from '../graph-v2/graph-document.js';
import { listSchedules, type ScheduleRow } from '../domains/schedule-registry.js';
import { parseGraphTemplateYaml } from '../self-implement/graph-yaml.js';
import type { TaskStore } from '../task-orchestrator/store.js';
import { isTerminalStatus, type Task } from '../task-orchestrator/types.js';
import {
  listTriggers,
  promoteTrigger,
  readTriggerDecl,
  registerTrigger,
  rollbackTrigger,
  type TriggerRow,
  type TriggerTickDeps,
} from './trigger-registry.js';

export type CronPortBundle = 'schedule-job' | 'crontab-line' | 'loop-cron' | 'session-cron';
export type CronPortAction = 'wallclock-keep' | 'already-ported' | 'port-to-condition' | 'retire-legacy';

export const CRON_PORT_BUNDLES: readonly CronPortBundle[] = [
  'schedule-job',
  'crontab-line',
  'loop-cron',
  'session-cron',
];

export interface WallclockKeepClass {
  readonly id: string;
  readonly description: string;
  readonly tokens: readonly string[];
}

export interface CronPortBundleDefaults {
  readonly defaultOwner: string;
  readonly defaultSupervisor: string;
  readonly defaultCooldownMin: number;
  readonly defaultMaxWaitMin: number;
}

export interface CronPortPolicy {
  readonly version: number;
  readonly defaults: {
    readonly owner: string;
    readonly supervisor: string;
    readonly cooldownMin: number;
    readonly maxWaitMin: number;
    readonly goalDeadlineMin: number;
    readonly maxAttempts: number;
    readonly backoffSec: readonly number[];
    readonly cutoverAfter: number;
  };
  readonly template: {
    readonly entryNode: string;
    readonly doneNode: string;
    readonly failedNode: string;
    readonly recipe: string;
  };
  readonly wallclockKeepClasses: readonly WallclockKeepClass[];
  readonly bundles: Readonly<Record<CronPortBundle, CronPortBundleDefaults>>;
}

export const cronPortPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'cron-port.yaml');

/** Parse `graphs/policies/cron-port.yaml` strictly (fail closed on missing or invalid fields). */
export function parseCronPortPolicy(text: string): CronPortPolicy {
  const doc = (parseYaml(text) ?? {}) as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('cron-port policy: version must be 1');
  const rawDefaults = (doc.defaults ?? {}) as Record<string, unknown>;
  const posInt = (obj: Record<string, unknown>, key: string, min = 0): number => {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min) {
      throw new Error(`cron-port policy: ${key} must be an integer >= ${min}`);
    }
    return v;
  };
  const str = (obj: Record<string, unknown>, key: string): string => {
    const v = obj[key];
    if (typeof v !== 'string' || !v.trim()) throw new Error(`cron-port policy: ${key} must be a non-empty string`);
    return v.trim();
  };
  const backoffRaw = rawDefaults.backoff_sec;
  if (!Array.isArray(backoffRaw) || !backoffRaw.length || !backoffRaw.every(v => typeof v === 'number' && Number.isInteger(v) && v >= 0)) {
    throw new Error('cron-port policy: defaults.backoff_sec must be a non-empty integer list');
  }
  const rawClasses = doc.wallclock_keep_classes;
  if (!Array.isArray(rawClasses) || !rawClasses.length) {
    throw new Error('cron-port policy: wallclock_keep_classes must be a non-empty list');
  }
  const wallclockKeepClasses: WallclockKeepClass[] = rawClasses.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`cron-port policy: wallclock_keep_classes[${idx}] must be an object`);
    }
    const r = item as Record<string, unknown>;
    const tokens = r.tokens;
    if (!Array.isArray(tokens) || !tokens.length || !tokens.every(t => typeof t === 'string' && t.trim())) {
      throw new Error(`cron-port policy: wallclock_keep_classes[${idx}].tokens must be a non-empty string list`);
    }
    return {
      id: str(r, 'id'),
      description: str(r, 'description'),
      tokens: tokens.map(t => t.trim().toLowerCase()),
    };
  });
  const rawBundles = (doc.bundles ?? {}) as Record<string, unknown>;
  const bundles = {} as Record<CronPortBundle, CronPortBundleDefaults>;
  for (const bundle of CRON_PORT_BUNDLES) {
    const entry = rawBundles[bundle];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`cron-port policy: bundles.${bundle} must be an object`);
    }
    const b = entry as Record<string, unknown>;
    bundles[bundle] = {
      defaultOwner: str(b, 'default_owner'),
      defaultSupervisor: str(b, 'default_supervisor'),
      defaultCooldownMin: posInt(b, 'default_cooldown_min', 0),
      defaultMaxWaitMin: posInt(b, 'default_max_wait_min', 1),
    };
  }
  const rawTemplate = (doc.template ?? {}) as Record<string, unknown>;
  const template = {
    entryNode: str(rawTemplate, 'entry_node'),
    doneNode: str(rawTemplate, 'done_node'),
    failedNode: str(rawTemplate, 'failed_node'),
    recipe: str(rawTemplate, 'recipe'),
  };
  return {
    version: 1,
    defaults: {
      owner: str(rawDefaults, 'owner'),
      supervisor: str(rawDefaults, 'supervisor'),
      cooldownMin: posInt(rawDefaults, 'cooldown_min', 0),
      maxWaitMin: posInt(rawDefaults, 'max_wait_min', 1),
      goalDeadlineMin: posInt(rawDefaults, 'goal_deadline_min', 1),
      maxAttempts: posInt(rawDefaults, 'max_attempts', 1),
      backoffSec: backoffRaw as number[],
      cutoverAfter: posInt(rawDefaults, 'cutover_after', 0),
    },
    template,
    wallclockKeepClasses,
    bundles,
  };
}

export function loadCronPortPolicy(root = resolve(import.meta.dir, '../..')): CronPortPolicy {
  return parseCronPortPolicy(readFileSync(cronPortPolicyPath(root), 'utf8'));
}

/** Optional in-session cron descriptor (Claude session cron or TUI `/loop` scheduler entry). */
export interface SessionCronEntry {
  readonly id: string;
  readonly name: string;
  readonly schedule: string;
  readonly promptOrCommand: string;
  readonly owner?: string;
  readonly supervisor?: string;
  readonly active?: boolean;
}

export interface CronPortInventoryEntry {
  readonly bundle: CronPortBundle;
  readonly sourceId: string;
  readonly name: string;
  readonly targetGraphId: string;
  readonly action: CronPortAction;
  readonly reason: string;
  readonly wallclockClass?: string;
  readonly cron: string | null;
  readonly command: string | null;
  readonly rawLine?: string | null;
  readonly graphFile?: string;
  readonly owner: string;
  readonly supervisor: string;
  readonly legacyScheduleId?: string;
  readonly taskId?: string;
}

export interface CronPortInventorySummary {
  readonly total: number;
  readonly byBundle: Readonly<Record<CronPortBundle, number>>;
  readonly byAction: Readonly<Record<CronPortAction, number>>;
  readonly remainingLegacyCrontab: number;
  readonly remainingLegacyPaths: number;
}

export interface CronPortInventory {
  readonly entries: readonly CronPortInventoryEntry[];
  readonly summary: CronPortInventorySummary;
}

export interface CronPortInventoryOptions {
  readonly root?: string;
  readonly policy?: CronPortPolicy;
  readonly scheduleDb?: Database;
  readonly schedules?: readonly ScheduleRow[];
  readonly crontabText?: string;
  readonly triggerDb?: Database;
  readonly triggers?: readonly TriggerRow[];
  readonly taskStore?: TaskStore;
  readonly tasks?: readonly Task[];
  readonly sessionCrons?: readonly SessionCronEntry[];
  readonly bundle?: CronPortBundle | 'all';
  readonly includeDisabled?: boolean;
}

const LOOP_MARKER_RE = /#\s*elanous-loop=([A-Za-z0-9][\w.-]*)\s*$/;
const CRON_LINE_RE = /^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.+)$/;

function normalizeSlug(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned || 'job';
}

function stableIdHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 8);
}

function matchWallclockClass(text: string, policy: CronPortPolicy): WallclockKeepClass | undefined {
  const lower = text.toLowerCase();
  return policy.wallclockKeepClasses.find(cls => cls.tokens.some(token => lower.includes(token)));
}

function scanGraphYamlFiles(dir: string): string[] {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const out: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...scanGraphYamlFiles(full));
    else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) out.push(full);
  }
  return out.sort();
}

function parseRawCrontabLines(text: string): Array<{ raw: string; cron: string; command: string }> {
  const rows: Array<{ raw: string; cron: string; command: string }> = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(trimmed)) continue;
    const match = CRON_LINE_RE.exec(trimmed);
    if (!match) continue;
    rows.push({ raw: trimmed, cron: match[1]!, command: match[2]! });
  }
  return rows;
}

function targetIdFor(bundle: CronPortBundle, name: string, sourceId: string): string {
  if (bundle === 'loop-cron') return normalizeSlug(sourceId);
  const slug = normalizeSlug(name);
  const suffix = stableIdHash(`${bundle}:${sourceId}`).slice(0, 6);
  return `port-${slug.slice(0, 28)}-${suffix}`;
}

/**
 * Build the complete 4-bundle inventory (`schedule-job`, `crontab-line`, `loop-cron`, `session-cron`),
 * classified against `graphs/policies/cron-port.yaml` and the live `graph-trigger-registry.db`.
 */
export function inventoryCronSources(options: CronPortInventoryOptions = {}): CronPortInventory {
  const root = resolve(options.root ?? resolve(import.meta.dir, '../..'));
  const policy = options.policy ?? loadCronPortPolicy(root);
  const schedules: readonly ScheduleRow[] = options.schedules ?? (options.scheduleDb ? listSchedules(options.scheduleDb) : []);
  const triggers: readonly TriggerRow[] = options.triggers ?? (options.triggerDb ? listTriggers(options.triggerDb) : []);
  const tasks: readonly Task[] = options.tasks ?? (options.taskStore ? options.taskStore.listTasks() : []);
  const sessionCrons: readonly SessionCronEntry[] = options.sessionCrons ?? [];

  const liveTriggerById = new Map<string, TriggerRow>();
  const liveTriggerByLegacySchedule = new Map<string, TriggerRow>();
  for (const trig of triggers) {
    if (trig.stage === 'retired') continue;
    liveTriggerById.set(trig.graphId, trig);
    if (trig.legacy?.kind === 'schedule') liveTriggerByLegacySchedule.set(trig.legacy.id, trig);
  }

  const seenRawLines = new Set<string>();
  const scheduleRowByLoopId = new Map<string, ScheduleRow>();
  for (const row of schedules) {
    if (row.raw) seenRawLines.add(row.raw.trim());
    const marker = LOOP_MARKER_RE.exec(`${row.command ?? ''} ${row.raw ?? ''}`);
    if (marker?.[1]) scheduleRowByLoopId.set(marker[1], row);
  }

  const entries: CronPortInventoryEntry[] = [];

  // 1. Bundle: schedule-job (schedules.db)
  for (const row of schedules) {
    if (!options.includeDisabled && !row.enabled) continue;
    const text = `${row.name} ${row.command ?? ''} ${row.raw ?? ''}`;
    const loopMarker = LOOP_MARKER_RE.exec(text)?.[1];
    if (loopMarker && loopMarker !== 'graph-trigger-tick') {
      // Claimed by the loop-cron bundle below so each legacy path has one canonical bundle owner.
      continue;
    }
    const defaults = policy.bundles['schedule-job'];
    const targetGraphId = targetIdFor('schedule-job', row.name, row.id);
    const wallclock = matchWallclockClass(text, policy);
    const existing = liveTriggerByLegacySchedule.get(row.id) ?? liveTriggerById.get(targetGraphId);

    let action: CronPortAction;
    let reason: string;
    if (wallclock) {
      action = 'wallclock-keep';
      reason = `CORE D21 wallclock class: ${wallclock.id}`;
    } else if (row.run_via === 'graph-trigger' || existing?.stage === 'live') {
      action = 'already-ported';
      reason = existing ? `managed by live trigger ${existing.graphId}` : 'run_via=graph-trigger';
    } else if (row.run_via === 'trigger') {
      action = 'port-to-condition';
      reason = 'legacy workflow-runtime schedule trigger → graph-trigger condition';
    } else {
      action = 'port-to-condition';
      reason = `legacy ${row.run_via} schedule job → graph-trigger condition`;
    }

    entries.push({
      bundle: 'schedule-job',
      sourceId: row.id,
      name: row.name,
      targetGraphId: existing?.graphId ?? targetGraphId,
      action,
      reason,
      ...(wallclock ? { wallclockClass: wallclock.id } : {}),
      cron: row.cron,
      command: row.command,
      rawLine: row.raw,
      owner: defaults.defaultOwner,
      supervisor: defaults.defaultSupervisor,
      legacyScheduleId: row.id,
    });
  }

  // 2. Bundle: crontab-line (raw crontab lines not yet in schedules.db)
  if (options.crontabText) {
    const defaults = policy.bundles['crontab-line'];
    for (const parsed of parseRawCrontabLines(options.crontabText)) {
      if (seenRawLines.has(parsed.raw)) continue;
      const loopMarker = LOOP_MARKER_RE.exec(parsed.raw)?.[1];
      if (loopMarker && loopMarker !== 'graph-trigger-tick') continue;
      const sourceId = `crontab-${stableIdHash(parsed.raw)}`;
      const name = parsed.command.split(/\s+/)[0]?.split('/').pop() || sourceId;
      const targetGraphId = targetIdFor('crontab-line', name, sourceId);
      const wallclock = matchWallclockClass(parsed.raw, policy);
      const existing = liveTriggerById.get(targetGraphId);

      let action: CronPortAction;
      let reason: string;
      if (wallclock) {
        action = 'wallclock-keep';
        reason = `CORE D20/D21 wallclock class: ${wallclock.id}`;
      } else if (existing?.stage === 'live') {
        action = 'retire-legacy';
        reason = `already served by live trigger ${existing.graphId}; remove raw crontab line`;
      } else {
        action = 'port-to-condition';
        reason = 'unmanaged raw crontab line → graph-trigger condition';
      }

      entries.push({
        bundle: 'crontab-line',
        sourceId,
        name,
        targetGraphId: existing?.graphId ?? targetGraphId,
        action,
        reason,
        ...(wallclock ? { wallclockClass: wallclock.id } : {}),
        cron: parsed.cron,
        command: parsed.command,
        rawLine: parsed.raw,
        owner: defaults.defaultOwner,
        supervisor: defaults.defaultSupervisor,
      });
    }
  }

  // 3. Bundle: loop-cron (legacy graphs declaring direct loop.trigger.cron outside trigger-registry)
  const loopDefaults = policy.bundles['loop-cron'];
  const graphsRoot = join(root, 'graphs');
  const seenLoopIds = new Set<string>();
  for (const file of scanGraphYamlFiles(graphsRoot)) {
    let doc: Record<string, unknown> | null = null;
    try { doc = readGraphFile(file) as Record<string, unknown> | null; }
    catch { continue; }
    if (!doc || typeof doc !== 'object') continue;
    const graphId = typeof doc.graph_id === 'string' ? doc.graph_id.trim() : '';
    const loop = doc.loop as Record<string, unknown> | undefined;
    if (!graphId || !loop || typeof loop !== 'object') continue;
    if (loop.managed_by === 'trigger-registry') continue;
    const trigger = loop.trigger as Record<string, unknown> | undefined;
    const cron = typeof trigger?.cron === 'string' ? trigger.cron.trim() : '';
    if (!cron) continue;

    seenLoopIds.add(graphId);
    const linkedSchedule = scheduleRowByLoopId.get(graphId);
    const existing = liveTriggerById.get(graphId);
    const owner = typeof loop.owner === 'string' && loop.owner.trim() ? loop.owner.trim() : loopDefaults.defaultOwner;
    const relFile = relative(root, file);
    const rawFromCrontab = options.crontabText
      ? parseRawCrontabLines(options.crontabText).find(r => LOOP_MARKER_RE.exec(r.raw)?.[1] === graphId)?.raw
      : undefined;

    let action: CronPortAction;
    let reason: string;
    if (existing?.stage === 'live' && !linkedSchedule?.enabled && !rawFromCrontab) {
      action = 'already-ported';
      reason = `live trigger ${existing.graphId} active and legacy loop cron removed`;
    } else if (existing?.stage === 'live') {
      action = 'retire-legacy';
      reason = `live trigger ${existing.graphId} active; remove remaining direct loop cron`;
    } else {
      action = 'port-to-condition';
      reason = `direct loop.trigger.cron in ${relFile} → condition trigger graph`;
    }

    entries.push({
      bundle: 'loop-cron',
      sourceId: graphId,
      name: typeof loop.title === 'string' && loop.title.trim() ? loop.title.trim() : graphId,
      targetGraphId: graphId,
      action,
      reason,
      cron,
      command: linkedSchedule?.command ?? `eln loop cron ${graphId} --graph ${relFile}`,
      rawLine: linkedSchedule?.raw ?? rawFromCrontab ?? null,
      graphFile: relFile,
      owner,
      supervisor: loopDefaults.defaultSupervisor,
      ...(linkedSchedule ? { legacyScheduleId: linkedSchedule.id } : {}),
    });
  }

  // Also catch orphaned `# elanous-loop=<id>` crontab/schedule lines whose graph YAML was removed
  for (const [loopId, row] of scheduleRowByLoopId.entries()) {
    if (loopId === 'graph-trigger-tick' || seenLoopIds.has(loopId)) continue;
    if (!options.includeDisabled && !row.enabled) continue;
    const existing = liveTriggerById.get(loopId);
    entries.push({
      bundle: 'loop-cron',
      sourceId: loopId,
      name: row.name,
      targetGraphId: loopId,
      action: existing?.stage === 'live' ? 'retire-legacy' : 'port-to-condition',
      reason: existing?.stage === 'live'
        ? `live trigger ${existing.graphId} active; remove orphaned loop cron row`
        : 'orphaned # elanous-loop schedule row → condition trigger graph',
      cron: row.cron,
      command: row.command,
      rawLine: row.raw,
      owner: loopDefaults.defaultOwner,
      supervisor: loopDefaults.defaultSupervisor,
      legacyScheduleId: row.id,
    });
  }

  // 4. Bundle: session-cron (TaskStore scheduled tasks + in-session /loop or Claude session crons)
  const sessionDefaults = policy.bundles['session-cron'];
  for (const task of tasks) {
    if (!task.scheduleText) continue;
    if (!options.includeDisabled && isTerminalStatus(task.status)) continue;
    const targetGraphId = targetIdFor('session-cron', task.title || task.id, task.id);
    const existing = liveTriggerById.get(targetGraphId);
    entries.push({
      bundle: 'session-cron',
      sourceId: task.id,
      name: task.title || task.id,
      targetGraphId: existing?.graphId ?? targetGraphId,
      action: isTerminalStatus(task.status) || existing?.stage === 'live' ? 'already-ported' : 'port-to-condition',
      reason: isTerminalStatus(task.status)
        ? `task already terminal (${task.status})`
        : 'TaskStore workflow-runtime scheduled task → graph-trigger condition',
      cron: task.scheduleText,
      command: task.description,
      owner: sessionDefaults.defaultOwner,
      supervisor: sessionDefaults.defaultSupervisor,
      taskId: task.id,
      ...(task.schedulerJobId ? { legacyScheduleId: task.schedulerJobId } : {}),
    });
  }

  for (const sc of sessionCrons) {
    if (!options.includeDisabled && sc.active === false) continue;
    const targetGraphId = targetIdFor('session-cron', sc.name, sc.id);
    const existing = liveTriggerById.get(targetGraphId);
    entries.push({
      bundle: 'session-cron',
      sourceId: sc.id,
      name: sc.name,
      targetGraphId: existing?.graphId ?? targetGraphId,
      action: existing?.stage === 'live' ? 'retire-legacy' : 'port-to-condition',
      reason: existing?.stage === 'live'
        ? `live trigger ${existing.graphId} active; stop legacy session cron`
        : 'in-session cron (/loop or Claude session cron) → graph-trigger condition',
      cron: sc.schedule,
      command: sc.promptOrCommand,
      owner: sc.owner ?? sessionDefaults.defaultOwner,
      supervisor: sc.supervisor ?? sessionDefaults.defaultSupervisor,
    });
  }

  const filtered = options.bundle && options.bundle !== 'all'
    ? entries.filter(e => e.bundle === options.bundle)
    : entries;

  const byBundle: Record<CronPortBundle, number> = {
    'schedule-job': 0,
    'crontab-line': 0,
    'loop-cron': 0,
    'session-cron': 0,
  };
  const byAction: Record<CronPortAction, number> = {
    'wallclock-keep': 0,
    'already-ported': 0,
    'port-to-condition': 0,
    'retire-legacy': 0,
  };
  let remainingLegacyCrontab = 0;
  let remainingLegacyPaths = 0;
  for (const entry of filtered) {
    byBundle[entry.bundle]++;
    byAction[entry.action]++;
    if (entry.action === 'port-to-condition' || entry.action === 'retire-legacy') {
      remainingLegacyPaths++;
      if (entry.bundle === 'schedule-job' || entry.bundle === 'crontab-line' || entry.bundle === 'loop-cron') {
        remainingLegacyCrontab++;
      }
    }
  }

  return {
    entries: filtered,
    summary: {
      total: filtered.length,
      byBundle,
      byAction,
      remainingLegacyCrontab,
      remainingLegacyPaths,
    },
  };
}

/** Compound condition spec (time + event/fact) attached to a ported trigger graph. */
export interface PortConditionSpec {
  /** Compound `when` tree (parsed by `trigger-conditions.ts:parseWhen`). */
  readonly when: Record<string, unknown>;
  readonly cooldownMin?: number;
  readonly maxWaitMin?: number;
  readonly onMaxWait?: 'fire' | 'card';
}

/** Default compound condition (time window + synthetic/live event ledger row) for a ported cron entry. */
export function defaultPortConditionFor(entry: CronPortInventoryEntry, policy: CronPortPolicy): PortConditionSpec {
  const bundleDefaults = policy.bundles[entry.bundle];
  return {
    when: {
      all: [
        { kind: 'minute-at-least', minute: 0 },
        {
          event: {
            ledger: '{stateRoot}/loops/cron-port-events.jsonl',
            match: { target: entry.targetGraphId, ready: true },
          },
        },
      ],
    },
    cooldownMin: bundleDefaults.defaultCooldownMin,
    maxWaitMin: bundleDefaults.defaultMaxWaitMin,
    onMaxWait: 'card',
  };
}

export interface BuiltTriggerGraph {
  readonly graphId: string;
  readonly yaml: string;
  readonly legacyDecl: { readonly kind: 'schedule'; readonly id: string } | { readonly kind: 'marker'; readonly path: string };
}

/**
 * Synthesize and validate a condition-trigger graph YAML (`graphs/triggers/<graphId>.yaml`)
 * for a ported legacy cron entry.
 */
export function buildPortedTriggerGraphYaml(
  entry: CronPortInventoryEntry,
  policy: CronPortPolicy,
  conditionOverride?: PortConditionSpec,
): BuiltTriggerGraph {
  const cond = conditionOverride ?? defaultPortConditionFor(entry, policy);
  const bundleDefaults = policy.bundles[entry.bundle];
  const legacyDecl = entry.legacyScheduleId
    ? { kind: 'schedule' as const, id: entry.legacyScheduleId }
    : { kind: 'marker' as const, path: `{stateRoot}/loops/cron-port/retired/${entry.targetGraphId}.json` };

  const doc = {
    graph_id: entry.targetGraphId,
    version: 1,
    supervisors: [
      {
        ref: `loop:${entry.supervisor}@1`,
        role: 'primary',
        scope: 'run',
        authority: ['repair', 'hitl'],
      },
    ],
    loop: {
      title: `Ported ${entry.bundle}: ${entry.name}`,
      managed_by: 'trigger-registry',
      owner: entry.owner,
      description: `Ported from ${entry.bundle} (${entry.sourceId}) via SCHEDULER-CRON-PORT-ALL`,
      trigger: {
        condition: {
          when: cond.when,
          cooldown_min: cond.cooldownMin ?? bundleDefaults.defaultCooldownMin,
          max_wait_min: cond.maxWaitMin ?? bundleDefaults.defaultMaxWaitMin,
          on_max_wait: cond.onMaxWait ?? 'fire',
        },
      },
      goal: {
        kind: 'ledger-line',
        path: `{stateRoot}/loops/cron-port/${entry.targetGraphId}.jsonl`,
        contains: entry.targetGraphId,
      },
      failure: {
        goal_deadline_min: policy.defaults.goalDeadlineMin,
        max_attempts: policy.defaults.maxAttempts,
        backoff_sec: [...policy.defaults.backoffSec],
      },
      cutover_after: policy.defaults.cutoverAfter,
      legacy: legacyDecl,
    },
    entry_node: policy.template.entryNode,
    terminal_nodes: [policy.template.doneNode, policy.template.failedNode],
    nodes: [
      {
        node_id: policy.template.entryNode,
        kind: 'agent',
        recipe: policy.template.recipe,
        max_visits: 1,
        input: {
          bundle: entry.bundle,
          sourceId: entry.sourceId,
          targetGraphId: entry.targetGraphId,
          ...(entry.command ? { command: entry.command } : {}),
        },
      },
      { node_id: policy.template.doneNode, kind: 'gate', recipe: 'none', max_visits: 1 },
      { node_id: policy.template.failedNode, kind: 'gate', recipe: 'none', max_visits: 1 },
    ],
    edges: [
      {
        from: policy.template.entryNode,
        on: 'outcome',
        map: { ok: policy.template.doneNode, fail: policy.template.failedNode, error: policy.template.failedNode },
      },
    ],
  };

  const yaml = stringifyYaml(doc);
  const parsed = parseGraphTemplateYaml(yaml);
  if (parsed.errors.length > 0) {
    throw new Error(`ported trigger ${entry.targetGraphId} failed graph validation: ${parsed.errors.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  }
  return { graphId: entry.targetGraphId, yaml, legacyDecl };
}

export interface CronPortReceipt {
  readonly ts: string;
  readonly kind: 'port' | 'retire' | 'rollback';
  readonly bundle: CronPortBundle;
  readonly sourceId: string;
  readonly graphId: string;
  readonly triggerFile?: string;
  readonly stage: string;
  readonly legacyRemovalRc: number;
  readonly legacyActions: readonly string[];
  readonly dryRun: boolean;
}

export interface PortCronEntriesOptions {
  readonly root: string;
  readonly stateRoot: string;
  readonly triggerDb: Database;
  readonly scheduleDb?: Database;
  readonly taskStore?: TaskStore;
  readonly entries: readonly CronPortInventoryEntry[];
  readonly policy?: CronPortPolicy;
  readonly conditionFor?: (entry: CronPortInventoryEntry) => PortConditionSpec | undefined;
  readonly triggersDir?: string;
  readonly dryRun?: boolean;
  readonly now?: () => Date;
  readonly vars?: { seatState: string; stateRoot: string };
  readonly scheduleAction?: (action: 'disable' | 'enable', id: string) => Promise<void>;
  readonly removeCrontabLine?: (rawLine: string) => Promise<number> | number;
  readonly stopSessionCron?: (sourceId: string) => Promise<number> | number;
  readonly postCard?: (owner: string, body: string) => Promise<string>;
}

export interface PortCronEntriesResult {
  readonly dryRun: boolean;
  readonly ported: readonly CronPortReceipt[];
  readonly skipped: ReadonlyArray<{ readonly sourceId: string; readonly bundle: CronPortBundle; readonly reason: string }>;
  readonly receiptsPath: string;
}

export const cronPortReceiptsPath = (stateRoot: string): string =>
  join(stateRoot, 'loops', 'cron-port-receipts.jsonl');

function appendReceipt(stateRoot: string, receipt: CronPortReceipt): void {
  const path = cronPortReceiptsPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(receipt)}\n`, 'utf8');
}

/**
 * Port selected inventory entries to condition-trigger graphs and remove their legacy execution paths.
 * Dry-run by default (`dryRun !== false`): makes zero filesystem/DB/crontab mutations when dry-run.
 */
export async function portCronEntries(options: PortCronEntriesOptions): Promise<PortCronEntriesResult> {
  const dryRun = options.dryRun !== false;
  const nowFn = options.now ?? (() => new Date());
  const policy = options.policy ?? loadCronPortPolicy(options.root);
  const triggersDir = options.triggersDir ?? join(options.root, 'graphs', 'triggers');
  const vars = options.vars ?? { seatState: join(options.stateRoot, 'seat-state'), stateRoot: options.stateRoot };
  const receiptsPath = cronPortReceiptsPath(options.stateRoot);

  const scheduleAction = options.scheduleAction ?? (async (action: 'disable' | 'enable', id: string) => {
    if (!options.scheduleDb) return;
    if (action === 'disable') {
      options.scheduleDb.run(
        `UPDATE schedule_registry SET enabled = 0, run_via = 'graph-trigger', disabled_reason = 'ported-to-graph-trigger' WHERE id = ?`,
        [id],
      );
    } else {
      options.scheduleDb.run(
        `UPDATE schedule_registry SET enabled = 1, run_via = 'crontab', disabled_reason = NULL WHERE id = ?`,
        [id],
      );
    }
  });
  const postCard = options.postCard ?? (async () => 'noop-card');

  const ported: CronPortReceipt[] = [];
  const skipped: Array<{ sourceId: string; bundle: CronPortBundle; reason: string }> = [];

  for (const entry of options.entries) {
    if (entry.action === 'wallclock-keep' || entry.action === 'already-ported') {
      skipped.push({ sourceId: entry.sourceId, bundle: entry.bundle, reason: entry.reason });
      continue;
    }

    const triggerFile = join(triggersDir, `${entry.targetGraphId}.yaml`);
    const relTriggerFile = relative(options.root, triggerFile);
    const built = entry.action === 'port-to-condition'
      ? buildPortedTriggerGraphYaml(entry, policy, options.conditionFor?.(entry))
      : undefined;

    if (dryRun) {
      ported.push({
        ts: nowFn().toISOString(),
        kind: entry.action === 'retire-legacy' ? 'retire' : 'port',
        bundle: entry.bundle,
        sourceId: entry.sourceId,
        graphId: entry.targetGraphId,
        ...(built ? { triggerFile: relTriggerFile } : {}),
        stage: 'dry-run',
        legacyRemovalRc: 0,
        legacyActions: [
          ...(built ? [`write:${relTriggerFile}`, `register:${entry.targetGraphId}`, `promote:${entry.targetGraphId}`] : []),
          `retire:${entry.bundle}:${entry.sourceId}`,
        ],
        dryRun: true,
      });
      continue;
    }

    const legacyActions: string[] = [];
    let legacyRemovalRc = 0;

    if (built) {
      mkdirSync(dirname(triggerFile), { recursive: true });
      writeFileSync(triggerFile, built.yaml, 'utf8');
      legacyActions.push(`write:${relTriggerFile}`);

      // Validate through the real trigger-registry reader before registration.
      const decl = readTriggerDecl(triggerFile, options.root);
      registerTrigger(options.triggerDb, decl, { now: nowFn() });
      legacyActions.push(`register:${decl.graphId}`);

      const promoteDeps: Pick<TriggerTickDeps, 'now' | 'vars' | 'scheduleAction' | 'postCard'> = {
        now: nowFn,
        vars,
        scheduleAction,
        postCard,
      };
      await promoteTrigger(options.triggerDb, decl.graphId, promoteDeps, `SCHEDULER-CRON-PORT-ALL (${entry.bundle})`);
      legacyActions.push(`promote:${decl.graphId}`);
    }

    // Explicit per-bundle legacy execution path retirement (CORE D25 removal rc).
    if (entry.bundle === 'schedule-job' && entry.legacyScheduleId) {
      if (options.scheduleDb) {
        options.scheduleDb.run(
          `UPDATE schedule_registry SET enabled = 0, run_via = 'graph-trigger', disabled_reason = 'ported-to-graph-trigger' WHERE id = ?`,
          [entry.legacyScheduleId],
        );
        legacyActions.push(`schedule-db:run_via=graph-trigger:${entry.legacyScheduleId}`);
      }
      if (entry.rawLine && options.removeCrontabLine) {
        const rc = await options.removeCrontabLine(entry.rawLine);
        if (rc !== 0) legacyRemovalRc = rc;
        legacyActions.push(`crontab-remove:rc=${rc}`);
      }
    } else if (entry.bundle === 'crontab-line') {
      if (entry.rawLine && options.removeCrontabLine) {
        const rc = await options.removeCrontabLine(entry.rawLine);
        if (rc !== 0) legacyRemovalRc = rc;
        legacyActions.push(`crontab-remove:rc=${rc}`);
      }
    } else if (entry.bundle === 'loop-cron') {
      if (entry.legacyScheduleId) {
        if (options.scheduleDb) {
          options.scheduleDb.run(
            `UPDATE schedule_registry SET enabled = 0, run_via = 'graph-trigger', disabled_reason = 'ported-to-graph-trigger' WHERE id = ?`,
            [entry.legacyScheduleId],
          );
          legacyActions.push(`schedule-db:disabled:${entry.legacyScheduleId}`);
        } else {
          await scheduleAction('disable', entry.legacyScheduleId);
          legacyActions.push(`schedule-action:disable:${entry.legacyScheduleId}`);
        }
      }
      if (entry.rawLine && options.removeCrontabLine) {
        const rc = await options.removeCrontabLine(entry.rawLine);
        if (rc !== 0) legacyRemovalRc = rc;
        legacyActions.push(`crontab-remove:rc=${rc}`);
      }
    } else if (entry.bundle === 'session-cron') {
      if (entry.taskId && options.taskStore) {
        const existingTask = options.taskStore.listTasks().find(t => t.id === entry.taskId);
        if (existingTask && !isTerminalStatus(existingTask.status)) {
          options.taskStore.saveTask({
            ...existingTask,
            status: 'superseded',
            scheduleText: undefined,
            updatedAt: nowFn().getTime(),
          });
          legacyActions.push(`task-store:superseded:${entry.taskId}`);
        }
      }
      if (entry.legacyScheduleId && options.scheduleDb) {
        options.scheduleDb.run(
          `UPDATE schedule_registry SET enabled = 0, run_via = 'graph-trigger', disabled_reason = 'ported-to-graph-trigger' WHERE id = ?`,
          [entry.legacyScheduleId],
        );
        legacyActions.push(`schedule-db:run_via=graph-trigger:${entry.legacyScheduleId}`);
      }
      if (options.stopSessionCron) {
        const rc = await options.stopSessionCron(entry.sourceId);
        if (rc !== 0) legacyRemovalRc = rc;
        legacyActions.push(`session-cron-stop:rc=${rc}`);
      }
    }

    const receipt: CronPortReceipt = {
      ts: nowFn().toISOString(),
      kind: entry.action === 'retire-legacy' ? 'retire' : 'port',
      bundle: entry.bundle,
      sourceId: entry.sourceId,
      graphId: entry.targetGraphId,
      ...(built ? { triggerFile: relTriggerFile } : {}),
      stage: 'live',
      legacyRemovalRc,
      legacyActions,
      dryRun: false,
    };
    appendReceipt(options.stateRoot, receipt);
    ported.push(receipt);
  }

  return { dryRun, ported, skipped, receiptsPath };
}

export interface RollbackCronPortOptions {
  readonly stateRoot: string;
  readonly triggerDb: Database;
  readonly scheduleDb?: Database;
  readonly graphId: string;
  readonly now?: () => Date;
  readonly vars?: { seatState: string; stateRoot: string };
  readonly scheduleAction?: (action: 'disable' | 'enable', id: string) => Promise<void>;
  readonly restoreCrontabLine?: (graphId: string) => Promise<number> | number;
  readonly removeTriggerFile?: string;
}

/** Roll back a ported trigger: re-enables the legacy path first, then demotes the trigger to shadow. */
export async function rollbackCronPort(options: RollbackCronPortOptions): Promise<CronPortReceipt> {
  const nowFn = options.now ?? (() => new Date());
  const vars = options.vars ?? { seatState: join(options.stateRoot, 'seat-state'), stateRoot: options.stateRoot };
  const scheduleAction = options.scheduleAction ?? (async (action: 'disable' | 'enable', id: string) => {
    if (!options.scheduleDb) return;
    if (action === 'enable') {
      options.scheduleDb.run(
        `UPDATE schedule_registry SET enabled = 1, run_via = 'crontab', disabled_reason = NULL WHERE id = ?`,
        [id],
      );
    }
  });
  const row = await rollbackTrigger(options.triggerDb, options.graphId, {
    now: nowFn,
    vars,
    scheduleAction,
  });
  const legacyActions: string[] = [`rollback:${options.graphId}`];
  let legacyRemovalRc = 0;
  if (options.restoreCrontabLine) {
    const rc = await options.restoreCrontabLine(options.graphId);
    if (rc !== 0) legacyRemovalRc = rc;
    legacyActions.push(`crontab-restore:rc=${rc}`);
  }
  if (options.removeTriggerFile && existsSync(options.removeTriggerFile)) {
    rmSync(options.removeTriggerFile);
    legacyActions.push(`remove:${options.removeTriggerFile}`);
  }
  const receipt: CronPortReceipt = {
    ts: nowFn().toISOString(),
    kind: 'rollback',
    bundle: row.legacy?.kind === 'schedule' ? 'schedule-job' : 'session-cron',
    sourceId: row.legacy?.kind === 'schedule' ? row.legacy.id : options.graphId,
    graphId: options.graphId,
    stage: row.stage,
    legacyRemovalRc,
    legacyActions,
    dryRun: false,
  };
  appendReceipt(options.stateRoot, receipt);
  return receipt;
}
