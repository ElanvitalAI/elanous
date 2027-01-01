import { organId, loopDirectoryId } from '../loop-agent/organ-id.js';
import { msgWakeSeam } from './msg-store-seams.js';
import { RENAMED_LOOP_AGENTS, V2_AGENT_SEATS } from '../loop-agent/seats.js';
import type { MessageOrigin } from './msg-envelope.js';

export const SEAT_ALIASES: Readonly<Record<string, string>> = {
  S: 'OP', OP: 'OP', COO: 'OP',
  T: 'MK', MK: 'MK', CMO: 'MK',
  O: 'TC', TC: 'TC', CTO: 'TC',
  F: 'UX', UX: 'UX', CXO: 'UX',
};

/** HAND-NAME-GENERAL — the registry's old-name → seat map (seat-registry.json `aliases`). Test seam: {@link setSeatAliasReader}. */
let seatAliasReader: (() => ReadonlyMap<string, string>) | null = null;
const liveSeatAliases = (): ReadonlyMap<string, string> => {
  try {
    const { resolveSeatStateRoot } = msgWakeSeam();
    const reg = require('../loops/seat-registry.js') as typeof import('../loops/seat-registry.js');
    return reg.registryAliasMap(reg.seatRegistryPath(resolveSeatStateRoot()));
  } catch { return new Map(); }
};
/** Replace the registry alias reader (tests · sims); null = the live registry. */
export function setSeatAliasReader(reader: (() => ReadonlyMap<string, string>) | null): void { seatAliasReader = reader; }

/** Can this name (trimmed, upper case) be a seat at all? */
export const isSeatId = (seat: string): boolean => /^[A-Z][A-Z0-9_-]{0,63}$/.test(seat);

/** Normalize historic role names and renamed seats (registry aliases) to the current seats; leave other valid seats usable. */
export function canonicalSeatId(value: string): string {
  if (typeof value !== 'string') throw new TypeError('seat must be a string');
  const seat = value.trim().toUpperCase();
  if (!isSeatId(seat)) throw new Error('invalid seat ID');
  if (Object.hasOwn(SEAT_ALIASES, seat)) return SEAT_ALIASES[seat]!;
  let renamed: string | undefined;
  try { renamed = (seatAliasReader ?? liveSeatAliases)().get(seat); } catch { renamed = undefined; }
  return organId(renamed ?? seat);
}

/**
 * SEAT-INBOX-PROTOCOL §1b back-compat across the known range only. A sender naming a registered
 * seat (alias or canonical) is that seat's agent body; a HUMAN-family sender is a person; TA/TOOL
 * senders are tool authors. Anything else is unknown — never asserted as agent or system.
 */
export function deriveMessageFromKind(sender: string): 'human' | 'agent' | 'tool' | null {
  const seat = sender.trim().toUpperCase();
  if (Object.hasOwn(SEAT_ALIASES, seat)) return 'agent';
  if (seat === 'HUMAN' || seat.startsWith('HUMAN-') || seat === 'PERSON' || seat === 'USER') return 'human';
  if (seat === 'TA' || seat.startsWith('TA-') || seat === 'TOOL' || seat.startsWith('TOOL-')) return 'tool';
  return null;
}

/** Structural origin for a sender-derived row. Unknown names stay unknown (no invented kind). */
export function derivedOrigin(sender: string): MessageOrigin | undefined {
  const kind = deriveMessageFromKind(sender);
  if (kind === null) return undefined;
  return { kind, seat: sender };
}

/** Normalize the public message address syntax while keeping seat IDs backward compatible. */
/** Loop agents (LOOP-AGENT v2) that read their own mail: `loop:<id>` → seat id. */
export const LOOP_AGENT_SEATS: Readonly<Record<string, string>> = { 'judge-butler': 'JUDGE-BUTLER', 'gate-desk': 'GATE-DESK', guardian: 'GUARDIAN' };

export function canonicalMessageAddress(value: string): string {
  if (typeof value !== 'string') throw new TypeError('message address must be a string');
  const address = value.trim();
  if (/^@coordinator$/i.test(address)) return '@coordinator';
  if (/^seat:/i.test(address)) return canonicalSeatId(address.slice(address.indexOf(':') + 1));
  // LOOP-AGENT v2 address (ELS-CHANNEL design · until the channel lands): `loop:judge-butler` → its mail seat `JUDGE-BUTLER`.
  // Only loop agents with a voice are addressable; any other `loop:` name stays invalid.
  const loopAgent = /^loop:([a-z][a-z0-9-]{0,62})$/i.exec(address);
  if (loopAgent && organId(loopAgent[1]!) !== loopAgent[1]!.toUpperCase()) return organId(loopAgent[1]!);
  const loopId = loopAgent ? loopDirectoryId(loopAgent[1]!.toLowerCase()) : '';
  if (loopAgent && Object.hasOwn(LOOP_AGENT_SEATS, loopId)) return LOOP_AGENT_SEATS[loopId]!;
  // SUPERVISOR-REVIVE-1127: the v2 supervisors on the generic shell (src/loop-agent/seats.ts).
  if (loopAgent && Object.hasOwn(V2_AGENT_SEATS, loopId)) return V2_AGENT_SEATS[loopId]!;
  // DSP-RENAME: a renamed agent's old id (`loop:hand-steward` in old scripts) → the new agent's address
  const renamed = loopAgent && Object.hasOwn(RENAMED_LOOP_AGENTS, loopId) ? RENAMED_LOOP_AGENTS[loopId]! : null;
  if (renamed && Object.hasOwn(V2_AGENT_SEATS, renamed)) return V2_AGENT_SEATS[renamed]!;
  if (/^group:/i.test(address)) {
    const name = address.slice(address.indexOf(':') + 1).trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw new Error('invalid group name');
    return name === 'all' ? 'ALL' : `group:${name}`;
  }
  const session = /^session:([A-Za-z0-9_.-]{1,128})$/i.exec(address);
  if (session) return `session:${session[1]}`;
  const pane = /^pane:([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+)$/i.exec(address)
    ?? /^([A-Za-z0-9_.-]+:p[0-9]+)$/i.exec(address);
  if (pane) return `pane:${pane[1]}`;
  const seatPane = /^([A-Za-z][A-Za-z0-9_-]{0,63})\/([A-Za-z0-9_.-]+)$/.exec(address);
  if (seatPane) return `${canonicalSeatId(seatPane[1]! )}/${seatPane[2]}`;
  return canonicalSeatId(address);
}

export function canonicalGroupAddress(value: string): string {
  const address = canonicalMessageAddress(/^group:/i.test(value.trim()) ? value : `group:${value}`);
  if (!address.startsWith('group:')) throw new Error('group address must be group:<name>');
  return address;
}
