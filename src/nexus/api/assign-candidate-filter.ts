/**
 * DSP-ASSIGN-SKIP-WIP-AND-LEASE-BLOCKED-1 — assign/claim-for candidate filtering.
 *
 * Excludes hands that already hold WIP (board cell, open PR cell, active writer lease, or recent claim)
 * or whose bound lease host disagrees with the hand's observed host before assign/claim-for hints are planned.
 */

export type AssignExclusionCode =
  | 'judge-hand'
  | 'unobserved'
  | 'wip-held'
  | 'not-idle'
  | 'hinted'
  | 'lease-host-mismatch'
  | 'dispatch-blocked';

export interface AssignCandidateLease {
  readonly seat?: string | null;
  readonly worker?: string | null;
  readonly host?: string | null;
  readonly cell?: string | null;
  readonly assignment?: {
    readonly worker?: string | null;
    readonly host?: string | null;
  } | null;
  readonly endedAt?: string | null;
}

export interface AssignCandidateHand {
  readonly seat: string;
  readonly state: 'idle' | 'working' | 'no-pane';
  readonly judge?: boolean;
  readonly unobserved?: boolean;
  readonly cell?: string | null;
  readonly wipCells?: readonly string[];
  readonly host?: string | null;
  readonly leaseHost?: string | null;
  readonly lease?: AssignCandidateLease | null;
  readonly since?: number;
  readonly runtime?: string;
  readonly model?: string;
}

export interface AssignCandidateFilterOptions<T extends AssignCandidateHand = AssignCandidateHand> {
  /** Active pull hints keyed by cell id (`hints[cell].seat`). */
  readonly hints?: Readonly<Record<string, { readonly seat: string }>>;
  /** Seats already claimed via `claim-for` within its hold window. */
  readonly claimedSeats?: ReadonlySet<string>;
  /** Seats known to hold an active WIP cell or writer lease (`activeWipSeats` or `seat -> cell`). */
  readonly wipSeats?: ReadonlySet<string> | ReadonlyMap<string, string>;
  /** Expected lease host per seat (`seat -> host`). */
  readonly leaseHostBySeat?: ReadonlyMap<string, string | null | undefined> | Readonly<Record<string, string | null | undefined>>;
  /** Active nexus leases joined by seat/worker. */
  readonly activeLeases?: readonly AssignCandidateLease[];
  /** Optional read-only dispatch block check (e.g. `workNext` peek or active lesson restriction). */
  readonly dispatchBlock?: (hand: T) => string | null | undefined;
}

export interface ExcludedAssignCandidate<T extends AssignCandidateHand = AssignCandidateHand> {
  readonly hand: T;
  readonly seat: string;
  readonly code: AssignExclusionCode;
  readonly reason: string;
}

export interface AssignCandidateFilterResult<T extends AssignCandidateHand = AssignCandidateHand> {
  readonly candidates: T[];
  readonly excluded: ExcludedAssignCandidate<T>[];
}

const up = (value: string | null | undefined): string => (value ?? '').trim().toUpperCase();

function normHost(host: string | null | undefined): string | null {
  const clean = (host ?? '').trim().toLowerCase();
  return clean ? clean : null;
}

function readLookup(
  table: ReadonlyMap<string, string | null | undefined> | Readonly<Record<string, string | null | undefined>> | undefined,
  seat: string,
  rawSeat: string,
): string | null {
  if (!table) return null;
  if (table instanceof Map) {
    return normHost(table.get(seat) ?? table.get(rawSeat) ?? table.get(rawSeat.toLowerCase()));
  }
  const record = table as Record<string, string | null | undefined>;
  if (Object.hasOwn(record, seat)) return normHost(record[seat]);
  if (Object.hasOwn(record, rawSeat)) return normHost(record[rawSeat]);
  for (const [key, value] of Object.entries(record)) {
    if (up(key) === seat) return normHost(value);
  }
  return null;
}

function activeSeatLeases(
  hand: AssignCandidateHand,
  seat: string,
  activeLeases: readonly AssignCandidateLease[] | undefined,
): AssignCandidateLease[] {
  const leases: AssignCandidateLease[] = [];
  if (hand.lease && !hand.lease.endedAt) leases.push(hand.lease);
  for (const lease of activeLeases ?? []) {
    if (lease.endedAt) continue;
    const holder = up(lease.assignment?.worker ?? lease.worker ?? lease.seat);
    const leaseSeat = up(lease.seat);
    if (holder === seat || leaseSeat === seat) leases.push(lease);
  }
  return leases;
}

type CandidateFilterTables = Pick<
  AssignCandidateFilterOptions<AssignCandidateHand>,
  'hints' | 'claimedSeats' | 'wipSeats' | 'leaseHostBySeat' | 'activeLeases'
>;

function detectHeldWip(
  hand: AssignCandidateHand,
  seat: string,
  options: CandidateFilterTables,
  leases: readonly AssignCandidateLease[],
): string | null {
  const held = new Set<string>();
  const directCell = (hand.cell ?? '').trim();
  if (directCell) held.add(directCell);
  for (const cell of hand.wipCells ?? []) {
    const clean = cell.trim();
    if (clean) held.add(clean);
  }
  for (const lease of leases) {
    const clean = (lease.cell ?? '').trim();
    if (clean) held.add(clean);
  }
  if (options.wipSeats instanceof Map) {
    for (const [k, cell] of options.wipSeats.entries()) {
      if (up(k) === seat) held.add(cell.trim() || 'active-lease');
    }
  } else if (options.wipSeats instanceof Set) {
    for (const k of options.wipSeats) {
      if (up(k) === seat) held.add('active-wip');
    }
  }
  if (options.claimedSeats) {
    for (const k of options.claimedSeats) {
      if (up(k) === seat) held.add('claimed-for');
    }
  }
  if (!held.size) return null;
  return `holds WIP (${[...held].join(', ')})`;
}

function detectLeaseHostMismatch(
  hand: AssignCandidateHand,
  seat: string,
  options: CandidateFilterTables,
  leases: readonly AssignCandidateLease[],
): string | null {
  const actualHost = normHost(hand.host);
  const expectedHosts = new Set<string>();
  const direct = normHost(hand.leaseHost);
  if (direct) expectedHosts.add(direct);
  const mapped = readLookup(options.leaseHostBySeat, seat, hand.seat);
  if (mapped) expectedHosts.add(mapped);
  for (const lease of leases) {
    const leaseHost = normHost(lease.assignment?.host ?? lease.host);
    if (leaseHost) expectedHosts.add(leaseHost);
  }
  if (!expectedHosts.size) return null;
  if (!actualHost) {
    return `lease host mismatch: hand host missing (expected ${[...expectedHosts].join(', ')})`;
  }
  const mismatched = [...expectedHosts].filter((expected) => expected !== actualHost);
  if (!mismatched.length) return null;
  return `lease host mismatch: hand host ${actualHost} !== lease host ${mismatched.join(', ')}`;
}

/**
 * Filter candidate hands for DSP `assign` / `claim-for` pairing.
 * Excludes WIP holders, lease-host mismatches, non-idle/judge/unobserved/hinted/dispatch-blocked hands,
 * returning both clean candidates and explicit exclusion reasons for every skipped hand.
 */
export function filterAssignCandidates<T extends AssignCandidateHand>(
  hands: readonly T[],
  options: AssignCandidateFilterOptions<T> = {},
): AssignCandidateFilterResult<T> {
  const hintedSeats = new Set(Object.values(options.hints ?? {}).map((hint) => up(hint.seat)));
  const candidates: T[] = [];
  const excluded: ExcludedAssignCandidate<T>[] = [];
  const drop = (hand: T, seat: string, code: AssignExclusionCode, reason: string): void => {
    excluded.push({ hand, seat, code, reason });
  };

  for (const hand of hands) {
    const seat = up(hand.seat);
    if (hand.judge) {
      drop(hand, seat, 'judge-hand', 'judge hand excluded from assign/claim-for dispatch');
      continue;
    }
    if (hand.unobserved) {
      drop(hand, seat, 'unobserved', `pane unobserved on host ${normHost(hand.host) ?? 'unknown'}`);
      continue;
    }
    const leases = activeSeatLeases(hand, seat, options.activeLeases);
    const wipReason = detectHeldWip(hand, seat, options, leases);
    if (wipReason) {
      drop(hand, seat, 'wip-held', wipReason);
      continue;
    }
    if (hand.state !== 'idle') {
      drop(hand, seat, 'not-idle', `hand state is ${hand.state}`);
      continue;
    }
    if (hintedSeats.has(seat)) {
      drop(hand, seat, 'hinted', 'already holds an active pull hint');
      continue;
    }
    const leaseMismatchReason = detectLeaseHostMismatch(hand, seat, options, leases);
    if (leaseMismatchReason) {
      drop(hand, seat, 'lease-host-mismatch', leaseMismatchReason);
      continue;
    }
    const blocked = options.dispatchBlock?.(hand)?.trim();
    if (blocked) {
      drop(hand, seat, 'dispatch-blocked', blocked);
      continue;
    }
    candidates.push(hand);
  }

  return { candidates, excluded };
}
