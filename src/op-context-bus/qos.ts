// BUS-QOS-LANES (0.4.4 · AMBA CHI QoS shape) — 3 YAML-defined priority lanes, interrupt (`✋`),
// mask/unmask routing, and same-shape notification coalescing (N -> 1) for OP context bus digests.
//
// Policy source of truth: graphs/policies/context-bus.yaml (`qos:` section).
// Zero hardcoded lane tables or caps in TS: malformed/unreadable YAML fails loudly and logs
// `bus.qos-policy-unreadable`.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { BusItem } from './bus.js';

export interface BusQosLane {
  readonly id: string;
  readonly priority: number;
  readonly maxItems: number;
  readonly types: readonly string[];
}

export interface BusQosInterruptPolicy {
  readonly markers: readonly string[];
  readonly bypassMask: boolean;
}

export interface BusQosCoalescePolicy {
  readonly enabled: boolean;
  readonly types: readonly string[];
}

export interface BusQosMaskPolicy {
  readonly maskedLanes: readonly string[];
  readonly maskedTypes: readonly string[];
}

export interface BusQosPolicy {
  readonly version: 1;
  readonly lanes: readonly BusQosLane[];
  readonly interrupt: BusQosInterruptPolicy;
  readonly coalesce: BusQosCoalescePolicy;
  readonly mask: BusQosMaskPolicy;
}

export interface CoalescedBusItem {
  readonly item: BusItem;
  readonly count: number;
  readonly mergedIds: readonly string[];
  readonly laneId: string;
  readonly priority: number;
  readonly interrupt: boolean;
}

export interface BusQosPlan {
  readonly entries: readonly CoalescedBusItem[];
  readonly totalInput: number;
  readonly interruptCount: number;
  readonly maskedCount: number;
  readonly coalescedInputCount: number;
  readonly coalescedOutputCount: number;
  readonly shownByLane: Readonly<Record<string, number>>;
  readonly droppedByLane: Readonly<Record<string, number>>;
  readonly overflowCount: number;
}

export const defaultBusQosPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'context-bus.yaml');

const policyCache = new Map<string, { readonly mtimeMs: number; readonly size: number; readonly policy: BusQosPolicy }>();

/** Clear in-memory YAML policy cache (used to verify restart/reload re-application). */
export function resetBusQosPolicyCache(): void {
  policyCache.clear();
}

function asStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new Error(`context-bus qos policy: ${field} must be an array`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !entry.trim()) {
      throw new Error(`context-bus qos policy: ${field} entries must be non-empty strings`);
    }
    out.push(entry.trim());
  }
  return out;
}

/** Pure YAML parser & strict validator for `graphs/policies/context-bus.yaml` `qos:` section. */
export function parseBusQosPolicy(text: string): BusQosPolicy {
  const raw = (parseYaml(text) ?? {}) as {
    version?: unknown;
    qos?: {
      lanes?: unknown;
      interrupt?: { markers?: unknown; bypass_mask?: unknown };
      coalesce?: { enabled?: unknown; types?: unknown };
      mask?: { masked_lanes?: unknown; masked_types?: unknown };
    };
  };
  if (raw.version !== 1) throw new Error('context-bus qos policy: version must be 1');
  if (!raw.qos || typeof raw.qos !== 'object') throw new Error('context-bus qos policy: missing qos section');
  if (!Array.isArray(raw.qos.lanes) || raw.qos.lanes.length === 0) {
    throw new Error('context-bus qos policy: qos.lanes must be a non-empty array');
  }

  const seenIds = new Set<string>();
  const seenTypes = new Set<string>();
  const lanes: BusQosLane[] = [];
  for (let idx = 0; idx < raw.qos.lanes.length; idx += 1) {
    const laneRaw = raw.qos.lanes[idx] as Record<string, unknown> | null;
    if (!laneRaw || typeof laneRaw !== 'object') throw new Error(`context-bus qos policy: qos.lanes[${idx}] invalid`);
    const id = typeof laneRaw.id === 'string' && laneRaw.id.trim() ? laneRaw.id.trim() : '';
    if (!id || seenIds.has(id)) throw new Error(`context-bus qos policy: duplicate or empty lane id at index ${idx}`);
    seenIds.add(id);
    const priority = laneRaw.priority;
    if (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0) {
      throw new Error(`context-bus qos policy: lane ${id} priority must be a non-negative integer`);
    }
    const maxItems = laneRaw.max_items;
    if (typeof maxItems !== 'number' || !Number.isInteger(maxItems) || maxItems <= 0) {
      throw new Error(`context-bus qos policy: lane ${id} max_items must be a positive integer`);
    }
    const types = asStringList(laneRaw.types, `qos.lanes[${id}].types`);
    if (types.length === 0) throw new Error(`context-bus qos policy: lane ${id} must declare at least one type`);
    for (const type of types) {
      if (seenTypes.has(type)) throw new Error(`context-bus qos policy: duplicate type ${type} across lanes`);
      seenTypes.add(type);
    }
    lanes.push({ id, priority, maxItems, types });
  }
  lanes.sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const intrRaw = raw.qos.interrupt;
  if (!intrRaw || typeof intrRaw !== 'object') throw new Error('context-bus qos policy: missing qos.interrupt');
  const markers = asStringList(intrRaw.markers, 'qos.interrupt.markers');
  if (markers.length === 0) throw new Error('context-bus qos policy: qos.interrupt.markers must be non-empty');
  if (typeof intrRaw.bypass_mask !== 'boolean') {
    throw new Error('context-bus qos policy: qos.interrupt.bypass_mask must be boolean');
  }

  const coalRaw = raw.qos.coalesce;
  if (!coalRaw || typeof coalRaw !== 'object') throw new Error('context-bus qos policy: missing qos.coalesce');
  if (typeof coalRaw.enabled !== 'boolean') throw new Error('context-bus qos policy: qos.coalesce.enabled must be boolean');
  const coalesceTypes = asStringList(coalRaw.types, 'qos.coalesce.types');

  const maskRaw = raw.qos.mask;
  if (!maskRaw || typeof maskRaw !== 'object') throw new Error('context-bus qos policy: missing qos.mask');
  const maskedLanes = asStringList(maskRaw.masked_lanes, 'qos.mask.masked_lanes');
  const maskedTypes = asStringList(maskRaw.masked_types, 'qos.mask.masked_types');

  return {
    version: 1,
    lanes,
    interrupt: { markers, bypassMask: intrRaw.bypass_mask },
    coalesce: { enabled: coalRaw.enabled, types: coalesceTypes },
    mask: { maskedLanes, maskedTypes },
  };
}

/** Load and strictly validate the YAML QoS policy from disk (stat-cached; logs on read/parse failure). */
export function loadBusQosPolicy(path = defaultBusQosPolicyPath()): BusQosPolicy {
  try {
    const st = statSync(path);
    const cached = policyCache.get(path);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.policy;
    }
    const policy = parseBusQosPolicy(readFileSync(path, 'utf8'));
    policyCache.set(path, { mtimeMs: st.mtimeMs, size: st.size, policy });
    return policy;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    try { debug.log('bus', 'bus.qos-policy-unreadable', { path, error: msg.slice(0, 200) }, { level: 'warn' }); }
    catch { /* fail-soft logger */ }
    throw error;
  }
}

export function tryLoadBusQosPolicy(path = defaultBusQosPolicyPath()):
  | { readonly ok: true; readonly policy: BusQosPolicy }
  | { readonly ok: false; readonly error: string } {
  try {
    return { ok: true, policy: loadBusQosPolicy(path) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Interrupt detection: `✋`, `prio:P0`, `urgent`, or any YAML-configured marker in body or refs. */
export function isBusInterrupt(item: BusItem, policy: BusQosPolicy): boolean {
  const body = item.body;
  for (const marker of policy.interrupt.markers) {
    const lower = marker.toLowerCase();
    if (body.includes(marker)) return true;
    if (item.refs.some((ref) => ref === marker || ref.toLowerCase() === lower)) return true;
  }
  return false;
}

/** Resolve an item's QoS lane from the YAML routing table (falls back to lowest declared lane for unknown types). */
export function qosLaneOf(item: BusItem, policy: BusQosPolicy): BusQosLane {
  const matched = policy.lanes.find((lane) => lane.types.includes(item.type));
  return matched ?? policy.lanes[policy.lanes.length - 1]!;
}

/** Effective lane rank (smaller = higher priority). Interrupts sort ahead of all normal lanes. */
export function qosRank(item: BusItem, policy: BusQosPolicy): number {
  if (isBusInterrupt(item, policy)) return -1;
  return qosLaneOf(item, policy).priority;
}

export function isBusMasked(
  item: BusItem,
  policy: BusQosPolicy,
  overrideMask?: Partial<BusQosMaskPolicy>,
): boolean {
  if (policy.interrupt.bypassMask && isBusInterrupt(item, policy)) return false;
  const maskedLanes = overrideMask?.maskedLanes ?? policy.mask.maskedLanes;
  const maskedTypes = overrideMask?.maskedTypes ?? policy.mask.maskedTypes;
  const lane = qosLaneOf(item, policy);
  return maskedLanes.includes(lane.id) || maskedTypes.includes(item.type);
}

/** Normalized shape key for same-shape notification coalescing (type + sender + normalized body). */
export function notificationCoalesceKey(item: BusItem): string {
  const body = item.body.replace(/\s+/gu, ' ').trim();
  return `${item.type}|${item.from.trim().toUpperCase()}|${body}`;
}

/**
 * Coalesce same-shape notifications (N -> 1) according to YAML `qos.coalesce`.
 * Interrupts (`✋` / `prio:P0`) are never coalesced into non-interrupt notifications.
 * Input order is preserved (representative = first/newest seen in each group).
 */
export function coalesceNotifications(
  items: readonly BusItem[],
  policy: BusQosPolicy,
): CoalescedBusItem[] {
  const out: CoalescedBusItem[] = [];
  const groups = new Map<string, { index: number; count: number; mergedIds: string[] }>();
  const coalesceSet = new Set(policy.coalesce.types);

  for (const item of items) {
    const lane = qosLaneOf(item, policy);
    const interrupt = isBusInterrupt(item, policy);
    if (!policy.coalesce.enabled || interrupt || !coalesceSet.has(item.type)) {
      out.push({ item, count: 1, mergedIds: [item.id], laneId: lane.id, priority: lane.priority, interrupt });
      continue;
    }
    const key = notificationCoalesceKey(item);
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.mergedIds.push(item.id);
      const prev = out[existing.index]!;
      // Keep the newest item id as representative while accumulating count and merged ids
      const rep = item.id > prev.item.id ? item : prev.item;
      out[existing.index] = {
        ...prev,
        item: rep,
        count: existing.count,
        mergedIds: [...existing.mergedIds],
      };
    } else {
      const index = out.length;
      const mergedIds = [item.id];
      groups.set(key, { index, count: 1, mergedIds });
      out.push({ item, count: 1, mergedIds, laneId: lane.id, priority: lane.priority, interrupt });
    }
  }
  return out;
}

/**
 * Plan a QoS-routed digest from `items` under `policy`:
 *  1. Apply mask (`qos.mask`, bypassed by interrupts when `bypass_mask: true`).
 *  2. Order by interrupt first -> lane priority asc -> ceo-request first within high lane -> newest id desc.
 *  3. Coalesce same-shape notifications (`N -> 1`) in coalesced types.
 *  4. Enforce per-lane `max_items` cap from highest lane downwards (interrupts are never dropped by lane cap).
 *  5. Emit structured `bus.qos-plan` debug log for audit/verification.
 */
export function planQosDigest(
  items: readonly BusItem[],
  policy: BusQosPolicy,
  opts: {
    readonly overrideMask?: Partial<BusQosMaskPolicy>;
    readonly enforceLaneCaps?: boolean;
    readonly emitLog?: boolean;
  } = {},
): BusQosPlan {
  const enforceLaneCaps = opts.enforceLaneCaps ?? true;
  let maskedCount = 0;
  const visible: BusItem[] = [];
  for (const item of items) {
    if (isBusMasked(item, policy, opts.overrideMask)) {
      maskedCount += 1;
    } else {
      visible.push(item);
    }
  }

  const sorted = [...visible].sort((a, b) =>
    qosRank(a, policy) - qosRank(b, policy)
    || Number(b.type === 'ceo-request') - Number(a.type === 'ceo-request')
    || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  const coalesced = coalesceNotifications(sorted, policy);
  const laneCapById = new Map(policy.lanes.map((lane) => [lane.id, lane.maxItems]));
  const shownByLane: Record<string, number> = {};
  const droppedByLane: Record<string, number> = {};
  for (const lane of policy.lanes) {
    shownByLane[lane.id] = 0;
    droppedByLane[lane.id] = 0;
  }

  const entries: CoalescedBusItem[] = [];
  let interruptCount = 0;
  let coalescedInputCount = 0;
  let coalescedOutputCount = 0;
  let overflowCount = 0;

  for (const entry of coalesced) {
    if (entry.count > 1) {
      coalescedInputCount += entry.count;
      coalescedOutputCount += 1;
    }
    if (entry.interrupt) {
      interruptCount += 1;
      entries.push(entry);
      shownByLane[entry.laneId] = (shownByLane[entry.laneId] ?? 0) + 1;
      continue;
    }
    const cap = laneCapById.get(entry.laneId);
    const current = shownByLane[entry.laneId] ?? 0;
    if (enforceLaneCaps && cap !== undefined && current >= cap) {
      droppedByLane[entry.laneId] = (droppedByLane[entry.laneId] ?? 0) + 1;
      overflowCount += 1;
      continue;
    }
    entries.push(entry);
    shownByLane[entry.laneId] = current + 1;
  }

  const plan: BusQosPlan = {
    entries,
    totalInput: items.length,
    interruptCount,
    maskedCount,
    coalescedInputCount,
    coalescedOutputCount,
    shownByLane,
    droppedByLane,
    overflowCount,
  };

  if (opts.emitLog !== false) {
    try {
      debug.log('bus', 'bus.qos-plan', {
        totalInput: plan.totalInput,
        interruptCount: plan.interruptCount,
        maskedCount: plan.maskedCount,
        coalescedInputCount: plan.coalescedInputCount,
        coalescedOutputCount: plan.coalescedOutputCount,
        shownByLane: plan.shownByLane,
        droppedByLane: plan.droppedByLane,
        overflowCount: plan.overflowCount,
      });
    } catch { /* fail-soft logger */ }
  }
  return plan;
}
