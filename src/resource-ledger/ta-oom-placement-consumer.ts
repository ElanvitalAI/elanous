// TA-OOM-PLACEMENT-CONSUMER (0.4.12 P1 · #39701 follow-up):
// Consumes `resource-ledger/placement-requests.jsonl` appended by `ta-oom-self-heal.ts`,
// selects an available host at the requested next-up tier (never downgrading),
// dispatches the relocation through the scheduler/RES assignment port,
// and appends idempotent assignment records to `resource-ledger/placement-assignments.jsonl`.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TIER_LADDER, type OomCause } from '../cli/ta-oom-self-heal.js';

export interface PlacementRequestRecord {
  readonly event: 'placement-request';
  readonly at: string;
  readonly subject: string;
  readonly cause: OomCause;
  readonly fromTier: string;
  readonly toTier: string;
}

export interface PlacementHostCandidate {
  readonly host: string;
  readonly tier: string;
  readonly available: boolean;
  readonly freeSlots?: number;
  readonly memoryGb?: number;
}

export interface PlacementAssignmentRecord {
  readonly event: 'placement-assigned' | 'placement-needs-op';
  readonly requestKey: string;
  readonly at: string;
  readonly consumedAt: string;
  readonly subject: string;
  readonly cause: OomCause;
  readonly fromTier: string;
  readonly toTier: string;
  readonly assignedHost: string | null;
  readonly assignedTier: string | null;
  readonly status: 'assigned' | 'needs-op';
  readonly reason: string;
}

export interface PlacementDispatcher {
  assign(assignment: {
    readonly subject: string;
    readonly cause: OomCause;
    readonly fromTier: string;
    readonly toTier: string;
    readonly host: string;
    readonly hostTier: string;
    readonly requestKey: string;
  }): void | Promise<void>;
}

export interface ConsumePlacementOptions {
  readonly hosts: readonly PlacementHostCandidate[];
  readonly dispatcher?: PlacementDispatcher;
  readonly allowHigherTierFallback?: boolean;
  readonly now?: () => Date;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function placementRequestsPath(ledgerRoot: string): string {
  return join(ledgerRoot, 'resource-ledger', 'placement-requests.jsonl');
}

export function placementAssignmentsPath(ledgerRoot: string): string {
  return join(ledgerRoot, 'resource-ledger', 'placement-assignments.jsonl');
}

export function placementRequestKey(
  req: Pick<PlacementRequestRecord, 'at' | 'subject' | 'cause' | 'fromTier' | 'toTier'>,
): string {
  return `${req.at}|${req.subject}|${req.cause}|${req.fromTier}|${req.toTier}`;
}

export function tierRank(tier: string): number {
  return TIER_LADDER.indexOf(tier);
}

/** Parses `resource-ledger/placement-requests.jsonl`, skipping blank or malformed lines. */
export function readPlacementRequests(ledgerRoot: string): PlacementRequestRecord[] {
  const path = placementRequestsPath(ledgerRoot);
  if (!existsSync(path)) return [];
  const rows: PlacementRequestRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const rec = asRecord(parsed);
    if (!rec || rec['event'] !== 'placement-request') continue;
    const at = typeof rec['at'] === 'string' ? rec['at'].trim() : '';
    const subject = typeof rec['subject'] === 'string' ? rec['subject'].trim() : '';
    const cause = rec['cause'] === 'oom' || rec['cause'] === 'sigkill' ? rec['cause'] : null;
    const fromTier = typeof rec['fromTier'] === 'string' ? rec['fromTier'].trim() : '';
    const toTier = typeof rec['toTier'] === 'string' ? rec['toTier'].trim() : '';
    if (!at || !subject || !cause || tierRank(fromTier) < 0 || tierRank(toTier) < 0) continue;
    if (tierRank(toTier) <= tierRank(fromTier)) continue;
    rows.push({ event: 'placement-request', at, subject, cause, fromTier, toTier });
  }
  return rows;
}

/** Reads previously recorded placement assignments from `resource-ledger/placement-assignments.jsonl`. */
export function readPlacementAssignments(ledgerRoot: string): PlacementAssignmentRecord[] {
  const path = placementAssignmentsPath(ledgerRoot);
  if (!existsSync(path)) return [];
  const rows: PlacementAssignmentRecord[] = [];
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const rec = asRecord(parsed);
    if (!rec || typeof rec['requestKey'] !== 'string') continue;
    rows.push(rec as unknown as PlacementAssignmentRecord);
  }
  return rows;
}

/** Selects the best available host for a relocation request. Never selects a tier smaller than `request.toTier`. */
export function selectRelocationHost(
  request: Pick<PlacementRequestRecord, 'fromTier' | 'toTier'>,
  hosts: readonly PlacementHostCandidate[],
  opts: { readonly allowHigherTierFallback?: boolean } = {},
): { readonly host: PlacementHostCandidate; readonly reason: string } | { readonly host: null; readonly reason: string } {
  const targetRank = tierRank(request.toTier);
  if (targetRank < 0) {
    return { host: null, reason: `unknown target tier: ${request.toTier}` };
  }

  const eligible = hosts.filter((candidate) => {
    if (!candidate.available) return false;
    if (candidate.freeSlots !== undefined && candidate.freeSlots <= 0) return false;
    const rank = tierRank(candidate.tier);
    if (rank < 0) return false;
    return opts.allowHigherTierFallback ? rank >= targetRank : rank === targetRank;
  });

  if (eligible.length === 0) {
    return {
      host: null,
      reason: `no available host at tier ${request.toTier}${opts.allowHigherTierFallback ? ' or higher' : ''}`,
    };
  }

  // Prefer smallest eligible tier >= toTier, then highest freeSlots, then highest memoryGb, then host name.
  const sorted = [...eligible].sort((a, b) => {
    const rankDiff = tierRank(a.tier) - tierRank(b.tier);
    if (rankDiff !== 0) return rankDiff;
    const slotDiff = (b.freeSlots ?? 0) - (a.freeSlots ?? 0);
    if (slotDiff !== 0) return slotDiff;
    const memDiff = (b.memoryGb ?? 0) - (a.memoryGb ?? 0);
    if (memDiff !== 0) return memDiff;
    return a.host.localeCompare(b.host);
  });

  const chosen = sorted[0]!;
  return {
    host: chosen,
    reason: chosen.tier === request.toTier
      ? `assigned to ${chosen.host} (${chosen.tier})`
      : `assigned to ${chosen.host} (${chosen.tier}, fallback from ${request.toTier})`,
  };
}

/**
 * Consumes unapplied `placement-requests.jsonl` entries once per `requestKey`, dispatches each relocation
 * to the scheduler/RES port, and appends the resulting assignment or `needs-op` outcome to
 * `resource-ledger/placement-assignments.jsonl`.
 */
export async function consumePlacementRequests(
  ledgerRoot: string,
  opts: ConsumePlacementOptions,
): Promise<PlacementAssignmentRecord[]> {
  const requests = readPlacementRequests(ledgerRoot);
  if (requests.length === 0) return [];

  const existingKeys = new Set(readPlacementAssignments(ledgerRoot).map((row) => row.requestKey));
  const pending = requests.filter((req) => !existingKeys.has(placementRequestKey(req)));
  if (pending.length === 0) return [];

  const now = opts.now ?? (() => new Date());
  const remainingSlots = new Map<string, number>();
  for (const host of opts.hosts) {
    if (host.freeSlots !== undefined) remainingSlots.set(host.host, host.freeSlots);
  }

  const emitted: PlacementAssignmentRecord[] = [];
  for (const req of pending) {
    const requestKey = placementRequestKey(req);
    const liveHosts: PlacementHostCandidate[] = opts.hosts.map((host) => ({
      ...host,
      ...(remainingSlots.has(host.host) ? { freeSlots: remainingSlots.get(host.host) } : {}),
    }));
    const selection = selectRelocationHost(req, liveHosts, {
      allowHigherTierFallback: opts.allowHigherTierFallback,
    });
    const consumedAt = now().toISOString();

    if (selection.host) {
      if (opts.dispatcher) {
        await opts.dispatcher.assign({
          subject: req.subject,
          cause: req.cause,
          fromTier: req.fromTier,
          toTier: req.toTier,
          host: selection.host.host,
          hostTier: selection.host.tier,
          requestKey,
        });
      }
      if (remainingSlots.has(selection.host.host)) {
        remainingSlots.set(selection.host.host, Math.max(0, (remainingSlots.get(selection.host.host) ?? 0) - 1));
      }
      emitted.push({
        event: 'placement-assigned',
        requestKey,
        at: req.at,
        consumedAt,
        subject: req.subject,
        cause: req.cause,
        fromTier: req.fromTier,
        toTier: req.toTier,
        assignedHost: selection.host.host,
        assignedTier: selection.host.tier,
        status: 'assigned',
        reason: selection.reason,
      });
    } else {
      emitted.push({
        event: 'placement-needs-op',
        requestKey,
        at: req.at,
        consumedAt,
        subject: req.subject,
        cause: req.cause,
        fromTier: req.fromTier,
        toTier: req.toTier,
        assignedHost: null,
        assignedTier: null,
        status: 'needs-op',
        reason: selection.reason,
      });
    }
  }

  const outPath = placementAssignmentsPath(ledgerRoot);
  mkdirSync(dirname(outPath), { recursive: true });
  appendFileSync(outPath, `${emitted.map((row) => JSON.stringify(row)).join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  return emitted;
}
