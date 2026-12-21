import { organId, loopDirectoryId } from '../loop-agent/organ-id.js';
import { registeredSeats } from '../seat-address/seat-address.js';
import { LOOP_AGENT_SEATS } from '../msg/msg-store.js';
import { V2_AGENT_SEATS } from '../loop-agent/seats.js';

/** The owner an alias forwards to (mail book forward chain) — null when not an alias or the book is unreadable. */
function aliasOwnerOf(name: string): string | null {
  try {
    const { currentAddressOf, readMailAddressBook } = require('../kit/mail-door/addresses.js') as typeof import('../kit/mail-door/addresses.js');
    const owner = currentAddressOf(name, readMailAddressBook());
    return owner && owner !== name ? owner : null;
  } catch { return null; }
}

/** Current single-root aliases. Address issuance and `loop:` aliases belong to a later slice. */
// `wake` = how a post reaches a body that is not already listening. The coordinator ticks on cron
// (08·12·18) until its SSE reply body is switched on; the guardian has no reply body to wake.
export const LOOP_MESSAGE_ROUTES = {
  orchestrator: { msgAddress: 'COORDINATOR', replyBody: 'rules', wake: 'cron' },
  guardian: { msgAddress: 'GUARDIAN', replyBody: 'agent', wake: 'cron' }, // 수호자 v2 reads its mail on every wake
} as const;

/**
 * Seat addresses share the table. A seat has no fixed `wake`: `wakeFrom: 'host'` says the path is
 * resolved on this host from the seat folder or a pty named after the seat (`resolveWake` in msg-wake.ts).
 */
const REGISTERED_HAND_SEATS = [
  'OPC', 'OPT', 'NT-1', 'NT-3', 'LEDGER', 'MVP-B', 'R-GCP1C',
  'R-OAUTH', 'R-TICKET', 'R-LLMNODE', 'Q-1', 'WIN-1', 'WIN-AZ',
  'ABSORB-1', 'ABSORB-3', 'ABSORB-4', 'NM-1', 'MOB-1', 'K-EAST', 'OP-P4D',
] as const;
const SEAT_ADDRESS_IDS = [...new Set([
  ...registeredSeats().map((entry) => entry.id.toUpperCase()),
  ...REGISTERED_HAND_SEATS,
])];

export const SEAT_MESSAGE_ROUTES: Readonly<Record<string, { msgAddress: string; replyBody: 'agent'; wakeFrom: 'host' }>> =
  Object.fromEntries(SEAT_ADDRESS_IDS.map((id) => [id, { msgAddress: id, replyBody: 'agent', wakeFrom: 'host' }]));

export type LoopReplyBody = 'none' | 'rules' | 'agent';
export type MessageWake = 'sse' | 'pty-inject' | 'herdr' | 'els' | 'tmux' | 'cron' | 'none';

export type PaneMessageAddress =
  | { kind: 'pane'; paneId: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'seat-pane'; seat: string; pane: string };

/** Parse concrete Herdr destinations without treating their IDs as seat names. */
export function parsePaneMessageAddress(address: string): PaneMessageAddress | null {
  const raw = address.trim();
  const session = /^session:([A-Za-z0-9_.-]{1,128})$/i.exec(raw);
  if (session) return { kind: 'session', sessionId: session[1]! };
  const pane = /^pane:([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+)$/i.exec(raw)
    ?? /^([A-Za-z0-9_.-]+:p[0-9]+)$/i.exec(raw);
  if (pane) return { kind: 'pane', paneId: pane[1]! };
  const seatPane = /^([A-Za-z][A-Za-z0-9_-]{0,63})\/([A-Za-z0-9_.-]+)$/.exec(raw);
  if (seatPane) return { kind: 'seat-pane', seat: organId(seatPane[1]!), pane: seatPane[2]! };
  return null;
}

export function loopMessageRoute(id: string): { msgAddress: string | null; replyBody: LoopReplyBody; wake: MessageWake } {
  return Object.hasOwn(LOOP_MESSAGE_ROUTES, id)
    ? LOOP_MESSAGE_ROUTES[id as keyof typeof LOOP_MESSAGE_ROUTES]
    : { msgAddress: null, replyBody: 'none', wake: 'none' };
}

/** The declared table row for one canonical address — a loop body or a seat — or null when unlisted. */
export function messageRouteFor(address: string): { msgAddress: string; replyBody: LoopReplyBody; wake?: MessageWake; wakeFrom?: 'host' } | null {
  const name = organId(address);
  // ALIAS-OWNER-WAKE (OP 12-10): an alias row in the mail book (src/kit/mail-door/addresses.yaml `forward:` — the one place) is
  // read and woken as its owner — the store already moves the post there; route/wake used to answer the dead body's cron.
  const owner = aliasOwnerOf(name);
  if (owner && owner !== name) { const r = messageRouteFor(owner); if (r) return { ...r, msgAddress: owner }; }
  const loop = Object.values(LOOP_MESSAGE_ROUTES).find(route => route.msgAddress === name);
  if (loop) return loop;
  // LOOP-AGENT v2 (e.g. JUDGE-BUTLER): its body reads its own mail on every wake (trigger: events ⊕ ≤10 min).
  if (Object.values(LOOP_AGENT_SEATS).includes(name)) return { msgAddress: name, replyBody: 'agent', wake: 'cron' };
  // SUPERVISOR-REVIVE-1127 v2 supervisors: the body answers its mail on every wake (trigger: subject events ⊕ max_wait).
  if (Object.values(V2_AGENT_SEATS).includes(name)) return { msgAddress: name, replyBody: 'agent', wake: 'cron' };
  return Object.hasOwn(SEAT_MESSAGE_ROUTES, name) ? SEAT_MESSAGE_ROUTES[name]! : null;
}

/** Process-mission identities are mail identities, separate from pane and seat routes. */
export function isMissionMessageAddress(address: string): boolean {
  return /^MISSION-[A-Z0-9][A-Z0-9_-]*$/i.test(address.trim());
}

/** A notice is advisory; durable posting to these valid names still succeeds. */
export function noReplyBodyNotice(address: string): string | null {
  const name = address.trim().toUpperCase();
  return name === 'ORCHESTRATOR' || name === 'STEWARD'
    ? '이 주소는 읽는 몸이 없다 — 지금은 OP'
    : null;
}

/** `loop:` is not yet a message address, so the normal address validator still rejects it. */
export function unsupportedLoopAddressNotice(address: string): string | null {
  if (!/^loop:/i.test(address.trim())) return null;
  const id = loopDirectoryId(address.trim().slice(5).toLowerCase());
  if (Object.hasOwn(LOOP_AGENT_SEATS, id)) return null; // an addressable loop agent (msg-store LOOP_AGENT_SEATS)
  if (Object.hasOwn(V2_AGENT_SEATS, id)) return null; // a v2 supervisor (src/loop-agent/seats.ts)
  const route = loopMessageRoute(id);
  return route.msgAddress && route.replyBody !== 'none'
    ? `${address.trim()} 는 아직 주소가 아니다 — 지금 읽는 주소는 ${route.msgAddress} (eln loop list --json 의 msgAddress)`
    : route.msgAddress
      ? `${address.trim()} 는 아직 주소가 아니다 — ${route.msgAddress}은 읽는 몸이 없다 — 지금은 OP (eln loop list --json 의 replyBody)`
    : `${address.trim()} 는 아직 주소가 아니다 — 읽는 몸이 없다. 지금은 OP (eln loop list --json 의 msgAddress)`;
}
