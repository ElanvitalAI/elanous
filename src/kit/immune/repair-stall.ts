import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { moveCase, openCase, readCases } from '../case-ledger/index.js';
import { readRepairRows, readRepairWake, repairConversion } from '../smart-merge/repair-lane.js';
import { openTriggerRegistry, tickTriggers, type TickEvent, type TriggerTickDeps } from '../../loops/trigger-registry.js';
import { readLedger } from '../../land-graph/land-graph.js';
import { triggerRegistryPath } from '../../loops/trigger-ledger-read.js';

const CASE_DOMAIN = 'immune-repair-lane';
const STALL_CASE_ID = 'repair-lane:stalled';

export interface RepairLanePatrolPolicy {
  readonly stallAfterMin: number;
  readonly owner: string;
  readonly triggers: readonly string[];
  readonly conversion?: { windowMin: number; minRepaired: number; floor: number; owner: string };
}

export interface RepairStallPorts {
  readonly stateRoot: string;
  readonly now: Date;
  readonly by: string;
  readonly policyDir?: string;
  readonly alert?: (to: string, body: string, subject: string) => void;
  readonly triggerReap?: (triggers: readonly string[]) => void;
}

export interface RepairStallResult {
  readonly stalled: boolean;
  readonly alerted: boolean;
  readonly reaped: boolean;
  readonly pendingWakes: number;
  readonly silentMin: number | null;
  readonly triggers: readonly string[];
  readonly skipped: string | null;
}

export function loadRepairLanePatrolPolicy(
  policyDir = resolve(import.meta.dir, '../../../graphs/policies'),
): RepairLanePatrolPolicy | null {
  try {
    const doc = parse(readFileSync(join(policyDir, 'immune.yaml'), 'utf8')) as {
      repair_lane_patrol?: { stall_after_min?: unknown; owner?: unknown; triggers?: unknown; conversion_window_min?: unknown; conversion_min_repaired?: unknown; conversion_floor?: unknown; conversion_owner?: unknown };
    } | null;
    const r = doc?.repair_lane_patrol;
    if (!r || typeof r.stall_after_min !== 'number' || !Number.isFinite(r.stall_after_min) || r.stall_after_min <= 0) return null;
    if (typeof r.owner !== 'string' || !r.owner.trim()) return null;
    const triggers = Array.isArray(r.triggers)
      ? r.triggers.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const { conversion_window_min: windowMin, conversion_min_repaired: minRepaired, conversion_floor: floor, conversion_owner: owner } = r;
    const conversion = typeof windowMin === 'number' && Number.isFinite(windowMin) && windowMin > 0
      && typeof minRepaired === 'number' && Number.isInteger(minRepaired) && minRepaired > 0
      && typeof floor === 'number' && Number.isFinite(floor) && floor >= 0 && floor <= 1
      && typeof owner === 'string' && owner.trim()
      ? { windowMin, minRepaired, floor, owner: owner.trim() } : undefined;
    return { stallAfterMin: r.stall_after_min, owner: r.owner.trim(), triggers, conversion };
  } catch {
    return null;
  }
}

/**
 * REPAIR-LANE-DIVERT-NOT-LOST immune antigen: when `repair-wake.json` has waiting PRs (`대기 > 0`)
 * while `repair-lane.jsonl` has recorded nothing for `stall_after_min` minutes, raise 1 deduplicated
 * alert and trigger a trigger-registry reap tick so finished-but-uncollected `running` fires recover.
 */
export function runRepairLaneStallPatrol(p: RepairStallPorts): RepairStallResult {
  const policy = loadRepairLanePatrolPolicy(p.policyDir);
  if (!policy) {
    return { stalled: false, alerted: false, reaped: false, pendingWakes: 0, silentMin: null, triggers: [], skipped: 'invalid repair_lane_patrol policy' };
  }
  const nowMs = p.now.getTime();
  const rows = readRepairRows(p.stateRoot).filter(r => !r.synthetic);
  if (policy.conversion) {
    const cp = policy.conversion;
    const counts = repairConversion(rows, readLedger(p.stateRoot), nowMs, cp.windowMin);
    const id = 'repair-lane:conversion';
    const open = readCases(p.stateRoot, CASE_DOMAIN).filter(c => c.id === id && c.state !== 'resolved');
    if (counts.repaired >= cp.minRepaired && counts.landed / counts.repaired < cp.floor) {
      const subject = `repair-lane conversion: repaired ${counts.repaired} → landed ${counts.landed}`;
      if (!open.length && openCase(p.stateRoot, { domain: CASE_DOMAIN, id, subject, owner: cp.owner,
        slaMin: cp.windowMin, by: p.by, why: `${subject}; below floor ${cp.floor} — investigate landing blockage`,
        meta: { ...counts, floor: cp.floor, windowMin: cp.windowMin, cause: 'landing conversion' },
      }, p.now)) p.alert?.(cp.owner, subject, id);
    } else {
      for (const c of open) moveCase(p.stateRoot, CASE_DOMAIN, c.id, 'resolved', { by: p.by, why: 'conversion recovered or cohort too small' }, p.now);
    }
  }
  const stallMs = policy.stallAfterMin * 60_000;
  const wakePrs = readRepairWake(p.stateRoot)?.prs ?? [];
  const settled = new Set(rows.filter(r => r.result !== 'transient').map(r => `${r.pr}@${r.head}`));
  const pending = wakePrs.filter(w => !settled.has(`${w.pr}@${w.head}`));

  let lastRepairMs: number | null = null;
  for (const r of rows) {
    const t = Date.parse(r.at);
    if (Number.isFinite(t) && (lastRepairMs === null || t > lastRepairMs)) lastRepairMs = t;
  }
  const silentMs = lastRepairMs === null ? Number.POSITIVE_INFINITY : Math.max(0, nowMs - lastRepairMs);
  const silentMin = Number.isFinite(silentMs) ? Math.floor(silentMs / 60_000) : null;

  let earliestWakeMs: number | null = null;
  for (const w of pending) {
    const t = Date.parse(w.at);
    if (Number.isFinite(t) && (earliestWakeMs === null || t < earliestWakeMs)) earliestWakeMs = t;
  }
  const waitAgeMs = earliestWakeMs === null ? 0 : Math.max(0, nowMs - earliestWakeMs);

  const openCases = readCases(p.stateRoot, CASE_DOMAIN).filter(c => c.id === STALL_CASE_ID && c.state !== 'resolved');
  if (pending.length === 0 || silentMs < stallMs) {
    for (const c of openCases) {
      moveCase(p.stateRoot, CASE_DOMAIN, c.id, 'resolved', {
        by: p.by,
        why: pending.length === 0 ? 'repair-wake queue drained' : `repair-lane active (${silentMin ?? 0}m ago)`,
      }, p.now);
    }
    return { stalled: false, alerted: false, reaped: false, pendingWakes: pending.length, silentMin, triggers: policy.triggers, skipped: null };
  }

  if (waitAgeMs < stallMs) {
    return { stalled: false, alerted: false, reaped: false, pendingWakes: pending.length, silentMin, triggers: policy.triggers, skipped: null };
  }

  const prsText = pending.slice(0, 5).map(w => `#${w.pr}`).join(', ');
  const subject = `[repair-lane stall] ${pending.length} pending wakes (${prsText}) · repair-lane.jsonl silent for ${silentMin === null ? 'an unknown duration' : `${silentMin}m`} (threshold ${policy.stallAfterMin}m)`;
  const why = `repair-wake pending ${pending.length} (${prsText}); repair-lane.jsonl silent ${silentMin ?? 'none'}m >= ${policy.stallAfterMin}m — kicking trigger reap tick`;
  let alerted = false;
  if (!openCases.length) {
    const opened = openCase(p.stateRoot, {
      domain: CASE_DOMAIN,
      id: STALL_CASE_ID,
      subject,
      owner: policy.owner,
      slaMin: policy.stallAfterMin,
      by: p.by,
      why,
      meta: {
        pendingWakes: pending.length,
        prs: pending.map(w => w.pr),
        lastRepairAt: lastRepairMs === null ? null : new Date(lastRepairMs).toISOString(),
        triggers: policy.triggers,
      },
    }, p.now);
    if (opened) {
      alerted = true;
      p.alert?.(policy.owner, `${subject} — starting trigger reap for ${policy.triggers.join(', ')}`, STALL_CASE_ID);
    }
  }

  let reaped = false;
  if (p.triggerReap) {
    p.triggerReap(policy.triggers);
    reaped = true;
  } else if (process.env.NODE_ENV !== 'test' && existsSync(triggerRegistryPath(p.stateRoot))) {
    try {
      const { spawnElanous } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
      for (const id of policy.triggers) {
        const child = spawnElanous(['loop', 'trigger', 'tick', '--state-root', p.stateRoot, '--only', id], { detached: true, stdio: 'ignore' });
        child.unref();
      }
      reaped = true;
    } catch { /* periodic trigger tick covers remaining beats */ }
  }
  return { stalled: true, alerted, reaped, pendingWakes: pending.length, silentMin, triggers: policy.triggers, skipped: null };
}

/** Async version used in sims / CLI: on stall, awaits `tickTriggers` over each declared repair trigger to reap finished runs. */
export async function patrolRepairLaneStallAndTick(
  p: Omit<RepairStallPorts, 'triggerReap'> & { triggerDeps?: TriggerTickDeps },
): Promise<RepairStallResult & { events: TickEvent[] }> {
  const events: TickEvent[] = [];
  let stalledTriggers: readonly string[] = [];
  const res = runRepairLaneStallPatrol({
    ...p,
    triggerReap: (triggers) => { stalledTriggers = triggers; },
  });
  if (!res.stalled || !p.triggerDeps || !existsSync(triggerRegistryPath(p.stateRoot))) {
    return { ...res, reaped: false, events };
  }
  const db = openTriggerRegistry(p.stateRoot);
  try {
    for (const id of stalledTriggers) {
      events.push(...await tickTriggers(db, p.triggerDeps, { only: id }));
    }
  } finally {
    db.close();
  }
  return { ...res, reaped: true, events };
}
