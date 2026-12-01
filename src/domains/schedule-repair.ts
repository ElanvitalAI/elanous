// ── schedule repair — failing cron repair / ✋ escalation + same-minute collision stagger (SCHED-RC-RED-REPAIR) ──
//
// Detects enabled schedules with last_exit !== 0 (or last_status === 'error') and fixed-minute cron collisions,
// plans deterministic repairs (chaining red-sweep-diff right after contract-red-sweep, passing --repo to
// repo-audit-weekly, or escalating unrepairable external failures with ✋ + quarantine) and staggers colliding
// same-minute jobs by stagger_step_min from graphs/policies/schedule-repair.yaml.
// Default is dry-run; --yes applies with crontab backup and updates schedule_registry.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  applyCrontab,
  inventoryCrontab,
  listSchedules,
  openSchedulesDb,
  parseCronLine,
  readCrontab,
  type ScheduleRow,
} from './schedule-registry.js';

export interface ScheduleRepairPolicy {
  readonly staggerStepMin: number;
}

export const scheduleRepairPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'schedule-repair.yaml');

/** Pure parser for graphs/policies/schedule-repair.yaml. */
export function parseScheduleRepairPolicy(text: string): ScheduleRepairPolicy {
  const doc = (parseYaml(text) ?? {}) as { version?: unknown; stagger_step_min?: unknown };
  if (doc.version !== 1) throw new Error('schedule-repair policy: version must be 1');
  const step = doc.stagger_step_min;
  if (typeof step !== 'number' || !Number.isSafeInteger(step) || step < 1 || step > 59) {
    throw new Error('schedule-repair policy: stagger_step_min must be an integer 1..59');
  }
  return { staggerStepMin: step };
}

let cachedPolicy: ScheduleRepairPolicy | undefined;
export function loadScheduleRepairPolicy(root?: string): ScheduleRepairPolicy {
  if (!root && cachedPolicy) return cachedPolicy;
  const loaded = parseScheduleRepairPolicy(readFileSync(scheduleRepairPolicyPath(root), 'utf8'));
  if (!root) cachedPolicy = loaded;
  return loaded;
}

export interface ScheduleCollisionGroup {
  readonly cron: string;
  readonly rows: readonly ScheduleRow[];
}

export type FailingScheduleRepairAction =
  | {
      readonly kind: 'chain-after';
      readonly row: ScheduleRow;
      readonly anchor: ScheduleRow;
      readonly newAnchorCommand: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'repair-command';
      readonly row: ScheduleRow;
      readonly newCommand: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'raise-hand';
      readonly row: ScheduleRow;
      readonly reason: string;
    };

export interface ScheduleStaggerAction {
  readonly kind: 'stagger';
  readonly row: ScheduleRow;
  readonly beforeCron: string;
  readonly afterCron: string;
}

export interface ScheduleRepairPlan {
  readonly failing: readonly ScheduleRow[];
  readonly collisions: readonly ScheduleCollisionGroup[];
  readonly repairs: readonly FailingScheduleRepairAction[];
  readonly staggers: readonly ScheduleStaggerAction[];
}

export interface ScheduleEscalation {
  readonly id: string;
  readonly name: string;
  readonly lastExit: number | null;
  readonly lastError: string | null;
  readonly reason: string;
}

export interface ScheduleRepairOptions {
  readonly yes?: boolean;
  /** Optional git repo root passed to repo-audit-weekly when repairing installed-dir git failures. */
  readonly repoRoot?: string;
  /** Optional durable log directory for chained sweep/diff logs (defaults to state logs path). */
  readonly durableLogDir?: string;
  /** Optional custom repair recipe hook for additional failing jobs. */
  readonly customRepair?: (row: ScheduleRow) => { readonly newCommand: string; readonly reason: string } | null;
  /** Policy override (tests); defaults to graphs/policies/schedule-repair.yaml. */
  readonly policy?: ScheduleRepairPolicy;
}

export interface ScheduleRepairDeps {
  readonly readRows?: () => readonly ScheduleRow[];
  readonly readCrontab?: () => string;
  readonly applyCrontab?: (text: string) => string;
  readonly inventory?: () => void;
  /** Probe a repaired command; return exit code 0 if healthy, non-zero to downgrade to raise-hand. */
  readonly verifyJob?: (row: ScheduleRow, command: string) => Promise<{ readonly exitCode: number; readonly error?: string }>;
  /** Record healthy result in schedules.db after verified repair. */
  readonly markHealthy?: (id: string) => void;
  /** Disable a quarantined or chained-standalone schedule in schedules.db. */
  readonly markDisabled?: (id: string, reason: string) => void;
  /** Update cron expression in schedules.db after staggering. */
  readonly markCronUpdated?: (id: string, cron: string) => void;
  /** Emit structured ✋ escalation for unrepairable failing jobs. */
  readonly raiseHand?: (escalation: ScheduleEscalation) => void | Promise<void>;
}

export interface ScheduleRepairResult {
  readonly dryRun: boolean;
  readonly before: {
    readonly failingCount: number;
    readonly collisionCount: number;
  };
  readonly actions: {
    readonly repaired: readonly string[];
    readonly chained: readonly string[];
    readonly raisedHand: readonly ScheduleEscalation[];
    readonly staggered: ReadonlyArray<{ readonly id: string; readonly name: string; readonly beforeCron: string; readonly afterCron: string }>;
  };
  readonly after: {
    readonly remainingFailing: number;
    readonly remainingCollisions: number;
  };
  readonly backup?: string;
}

const FIXED_CRON_SLOT = /^(\d{1,2})\s+(\d{1,2})\s+(\S+)\s+(\S+)\s+(\S+)$/;
const SAFE_PATH = /^\/[A-Za-z0-9._@+\/-]*$/;

function normalizeCron(cron: string | null | undefined): string | null {
  if (!cron) return null;
  return cron.trim().replace(/\s+/g, ' ') || null;
}

function parseFixedCronSlot(cron: string | null | undefined): {
  minute: number;
  hour: number;
  dom: string;
  month: string;
  dow: string;
  normalized: string;
} | null {
  const norm = normalizeCron(cron);
  if (!norm) return null;
  const m = FIXED_CRON_SLOT.exec(norm);
  if (!m) return null;
  const minute = Number(m[1]);
  const hour = Number(m[2]);
  if (!Number.isSafeInteger(minute) || minute < 0 || minute > 59) return null;
  if (!Number.isSafeInteger(hour) || hour < 0 || hour > 23) return null;
  return {
    minute,
    hour,
    dom: m[3]!,
    month: m[4]!,
    dow: m[5]!,
    normalized: `${minute} ${hour} ${m[3]!} ${m[4]!} ${m[5]!}`,
  };
}

/** Enabled schedules whose last recorded run exited non-zero or recorded error status. */
export function findFailingSchedules(rows: readonly ScheduleRow[]): ScheduleRow[] {
  return rows
    .filter((row) => row.enabled === 1 && (row.last_status === 'error' || (row.last_exit !== null && row.last_exit !== undefined && row.last_exit !== 0)))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Enabled schedules colliding on the exact same fixed minute/hour/dom/month/dow cron slot. */
export function findSameMinuteCollisions(rows: readonly ScheduleRow[]): ScheduleCollisionGroup[] {
  const groups = new Map<string, ScheduleRow[]>();
  for (const row of rows) {
    if (row.enabled !== 1) continue;
    const slot = parseFixedCronSlot(row.cron);
    if (!slot) continue;
    const list = groups.get(slot.normalized) ?? [];
    list.push(row);
    groups.set(slot.normalized, list);
  }
  const out: ScheduleCollisionGroup[] = [];
  for (const [cron, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    out.push({ cron, rows: list });
  }
  return out;
}

/** Count excess colliding schedules across all collision groups (group of 3 = 2 collisions). */
export function countSameMinuteCollisions(rows: readonly ScheduleRow[]): number {
  return findSameMinuteCollisions(rows).reduce((sum, group) => sum + (group.rows.length - 1), 0);
}

/** Advance a fixed cron slot by multiples of stepMin until an unoccupied minute slot is found. */
export function nextFreeStaggerCron(baseCron: string, occupied: ReadonlySet<string>, stepMin: number): string {
  const slot = parseFixedCronSlot(baseCron);
  if (!slot) throw new Error(`cannot stagger non-fixed cron: ${baseCron}`);
  const baseTotal = slot.hour * 60 + slot.minute;
  const slotsPerDay = Math.floor((24 * 60) / stepMin);
  for (let i = 1; i <= slotsPerDay; i += 1) {
    const total = (baseTotal + i * stepMin) % (24 * 60);
    const nextHour = Math.floor(total / 60);
    const nextMin = total % 60;
    const candidate = `${nextMin} ${nextHour} ${slot.dom} ${slot.month} ${slot.dow}`;
    if (!occupied.has(candidate)) return candidate;
  }
  throw new Error(`no free stagger slot available for ${baseCron}`);
}

function buildChainedSweepCommand(anchorCommand: string, durableLogPath: string): string {
  const strippedRedirect = anchorCommand.replace(/\s*>>\s*\S+(?:\s+2>&1)?\s*$/, '').trim();
  const sweepStep = `${strippedRedirect} >> ${durableLogPath} 2>&1`;
  const diffStep = `bun scripts/red-sweep-diff.ts --log ${durableLogPath} --notify --allow-baseline >> ${durableLogPath}.diff.log 2>&1`;
  return `${sweepStep} && ${diffStep}`;
}

function buildRepoAuditRepairCommand(command: string, repoRoot: string): string {
  if (/--repo\s+\S+/.test(command)) return command;
  const redirectMatch = /(\s*>>\s*\S+(?:\s+2>&1)?\s*)$/.exec(command);
  if (redirectMatch) {
    const head = command.slice(0, redirectMatch.index).trimEnd();
    return `${head} --repo ${repoRoot}${redirectMatch[1]}`;
  }
  return `${command.trimEnd()} --repo ${repoRoot}`;
}

/** Pure planner: turns current schedule rows into failing-job repairs/escalations and collision staggers. */
export function planScheduleRepair(
  rows: readonly ScheduleRow[],
  options: ScheduleRepairOptions = {},
): ScheduleRepairPlan {
  const policy = options.policy ?? loadScheduleRepairPolicy();
  const failing = findFailingSchedules(rows);
  const collisions = findSameMinuteCollisions(rows);
  const repairs: FailingScheduleRepairAction[] = [];
  const disabledByRepair = new Set<string>();

  const anchorSweep = rows.find((r) => r.enabled === 1 && r.name.includes('contract-red-sweep'));
  const durableLogPath = join(options.durableLogDir ?? '$HOME/.elanous/logs', 'contract-red-sweep.log');

  for (const row of failing) {
    const custom = options.customRepair?.(row);
    if (custom) {
      repairs.push({ kind: 'repair-command', row, newCommand: custom.newCommand, reason: custom.reason });
      continue;
    }
    if (row.name.includes('red-sweep-diff') && anchorSweep && anchorSweep.command) {
      repairs.push({
        kind: 'chain-after',
        row,
        anchor: anchorSweep,
        newAnchorCommand: buildChainedSweepCommand(anchorSweep.command, durableLogPath),
        reason: `chain red-sweep-diff immediately after ${anchorSweep.name} using durable log (eliminates /tmp GC rc=2)`,
      });
      disabledByRepair.add(row.id);
      continue;
    }
    if (row.name.includes('repo-audit') && row.command && options.repoRoot && SAFE_PATH.test(options.repoRoot)) {
      repairs.push({
        kind: 'repair-command',
        row,
        newCommand: buildRepoAuditRepairCommand(row.command, options.repoRoot),
        reason: `bind repo-audit to git checkout --repo ${options.repoRoot}`,
      });
      continue;
    }
    repairs.push({
      kind: 'raise-hand',
      row,
      reason: `unrepairable failing schedule (rc=${row.last_exit ?? 'error'}${row.last_error ? ` · ${row.last_error}` : ''}) — escalate ✋ and quarantine`,
    });
    disabledByRepair.add(row.id);
  }

  // Compute collision staggers on rows that remain enabled after repair/quarantine.
  const activeAfterRepair = rows.filter((r) => r.enabled === 1 && !disabledByRepair.has(r.id));
  const occupied = new Set<string>();
  for (const row of activeAfterRepair) {
    const slot = parseFixedCronSlot(row.cron);
    if (slot) occupied.add(slot.normalized);
  }

  const staggers: ScheduleStaggerAction[] = [];
  for (const group of findSameMinuteCollisions(activeAfterRepair)) {
    // Keep the first job at the base slot; stagger every subsequent colliding job by policy.staggerStepMin.
    for (const colliding of group.rows.slice(1)) {
      const nextCron = nextFreeStaggerCron(group.cron, occupied, policy.staggerStepMin);
      occupied.add(nextCron);
      staggers.push({
        kind: 'stagger',
        row: colliding,
        beforeCron: group.cron,
        afterCron: nextCron,
      });
    }
  }

  return { failing, collisions, repairs, staggers };
}

function rewriteCrontabLines(
  rawCrontab: string,
  updates: {
    readonly disableIds: ReadonlyMap<string, string>;
    readonly commandOverrides: ReadonlyMap<string, string>;
    readonly cronOverrides: ReadonlyMap<string, string>;
    readonly rowsByRaw: ReadonlyMap<string, ScheduleRow>;
  },
): string {
  const lines = rawCrontab.split('\n');
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const row = updates.rowsByRaw.get(trimmed);
    if (!row) return line;
    const disableReason = updates.disableIds.get(row.id);
    if (disableReason) {
      return `# [schedule-repair: ${disableReason}] ${trimmed}`;
    }
    const parsed = parseCronLine(trimmed);
    if (!parsed) return line;
    const nextCron = updates.cronOverrides.get(row.id) ?? parsed.cron;
    const nextCommand = updates.commandOverrides.get(row.id) ?? parsed.command;
    if (nextCron === parsed.cron && nextCommand === parsed.command) return line;
    return `${nextCron} ${nextCommand}`;
  });
  return nextLines.join('\n');
}

function defaultReadRows(): ScheduleRow[] {
  const db = openSchedulesDb();
  try {
    return listSchedules(db);
  } finally {
    db.close();
  }
}

function defaultMarkHealthy(id: string): void {
  const db = openSchedulesDb();
  try {
    db.prepare(`UPDATE schedule_registry SET last_status = 'ok', last_exit = 0, last_error = NULL WHERE id = ?`).run(id);
  } finally {
    db.close();
  }
}

function defaultMarkDisabled(id: string, reason: string): void {
  const db = openSchedulesDb();
  try {
    db.prepare(`UPDATE schedule_registry SET enabled = 0, disabled_reason = ? WHERE id = ?`).run(reason, id);
  } finally {
    db.close();
  }
}

function defaultMarkCronUpdated(id: string, cron: string): void {
  const db = openSchedulesDb();
  try {
    db.prepare(`UPDATE schedule_registry SET cron = ? WHERE id = ?`).run(cron, id);
  } finally {
    db.close();
  }
}

/** Plan and (when yes=true) apply failing-schedule repairs, ✋ escalations, and same-minute collision staggers. */
export async function repairSchedules(
  options: ScheduleRepairOptions = {},
  deps: ScheduleRepairDeps = {},
): Promise<ScheduleRepairResult> {
  const readRows = deps.readRows ?? defaultReadRows;
  const rows = readRows();
  const plan = planScheduleRepair(rows, options);
  const before = {
    failingCount: plan.failing.length,
    collisionCount: countSameMinuteCollisions(rows),
  };

  if (options.yes !== true) {
    return {
      dryRun: true,
      before,
      actions: {
        repaired: plan.repairs.filter((a) => a.kind === 'repair-command').map((a) => a.row.name),
        chained: plan.repairs.filter((a) => a.kind === 'chain-after').map((a) => a.row.name),
        raisedHand: plan.repairs
          .filter((a): a is Extract<FailingScheduleRepairAction, { kind: 'raise-hand' }> => a.kind === 'raise-hand')
          .map((a) => ({
            id: a.row.id,
            name: a.row.name,
            lastExit: a.row.last_exit ?? null,
            lastError: a.row.last_error ?? null,
            reason: a.reason,
          })),
        staggered: plan.staggers.map((s) => ({
          id: s.row.id,
          name: s.row.name,
          beforeCron: s.beforeCron,
          afterCron: s.afterCron,
        })),
      },
      after: {
        remainingFailing: before.failingCount,
        remainingCollisions: before.collisionCount,
      },
    };
  }

  const repaired: string[] = [];
  const chained: string[] = [];
  const raisedHand: ScheduleEscalation[] = [];
  const staggered: Array<{ readonly id: string; readonly name: string; readonly beforeCron: string; readonly afterCron: string }> = [];

  const disableIds = new Map<string, string>();
  const commandOverrides = new Map<string, string>();
  const cronOverrides = new Map<string, string>();
  const markHealthy = deps.markHealthy ?? defaultMarkHealthy;
  const markDisabled = deps.markDisabled ?? defaultMarkDisabled;
  const markCronUpdated = deps.markCronUpdated ?? defaultMarkCronUpdated;

  const escalate = async (row: ScheduleRow, reason: string): Promise<void> => {
    const escalation: ScheduleEscalation = {
      id: row.id,
      name: row.name,
      lastExit: row.last_exit ?? null,
      lastError: row.last_error ?? null,
      reason,
    };
    raisedHand.push(escalation);
    disableIds.set(row.id, 'quarantined-raise-hand');
    await deps.raiseHand?.(escalation);
  };

  for (const action of plan.repairs) {
    if (action.kind === 'raise-hand') {
      await escalate(action.row, action.reason);
      continue;
    }
    const targetRow = action.kind === 'chain-after' ? action.anchor : action.row;
    const nextCmd = action.kind === 'chain-after' ? action.newAnchorCommand : action.newCommand;
    const probe = deps.verifyJob ? await deps.verifyJob(action.row, nextCmd) : { exitCode: 0 };
    if (probe.exitCode !== 0) {
      await escalate(
        action.row,
        `repair verification still exited ${probe.exitCode}${probe.error ? ` (${probe.error})` : ''} — escalate ✋`,
      );
      continue;
    }
    commandOverrides.set(targetRow.id, nextCmd);
    if (action.kind === 'chain-after') {
      disableIds.set(action.row.id, `chained-after:${action.anchor.name}`);
      chained.push(action.row.name);
    } else {
      repaired.push(action.row.name);
    }
  }

  for (const s of plan.staggers) {
    if (disableIds.has(s.row.id)) continue;
    cronOverrides.set(s.row.id, s.afterCron);
    staggered.push({ id: s.row.id, name: s.row.name, beforeCron: s.beforeCron, afterCron: s.afterCron });
  }

  let backup: string | undefined;
  const hasCrontabChange = disableIds.size > 0 || commandOverrides.size > 0 || cronOverrides.size > 0;
  if (hasCrontabChange) {
    const readTab = deps.readCrontab ?? readCrontab;
    const applyTab = deps.applyCrontab ?? applyCrontab;
    const rowsByRaw = new Map<string, ScheduleRow>();
    for (const r of rows) {
      if (r.raw) rowsByRaw.set(r.raw.trim(), r);
    }
    const updatedTab = rewriteCrontabLines(readTab(), { disableIds, commandOverrides, cronOverrides, rowsByRaw });
    backup = applyTab(updatedTab);
    if (deps.inventory) {
      deps.inventory();
    } else if (!deps.readRows) {
      const db = openSchedulesDb();
      try { inventoryCrontab(db); } finally { db.close(); }
    }
  }

  // Persist post-repair state into schedule_registry so active failing count & collision count reflect verified state.
  for (const [id, reason] of disableIds) markDisabled(id, reason);
  for (const name of repaired) {
    const row = plan.failing.find((r) => r.name === name);
    if (row) markHealthy(row.id);
  }
  for (const name of chained) {
    const row = plan.failing.find((r) => r.name === name);
    if (row) markHealthy(row.id);
  }
  for (const [id, cron] of cronOverrides) markCronUpdated(id, cron);

  const postRows = readRows();
  return {
    dryRun: false,
    before,
    actions: { repaired, chained, raisedHand, staggered },
    after: {
      remainingFailing: findFailingSchedules(postRows).length,
      remainingCollisions: countSameMinuteCollisions(postRows),
    },
    ...(backup ? { backup } : {}),
  };
}
