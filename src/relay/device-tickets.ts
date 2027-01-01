// Admission tickets for a person's small devices (DEVICE-CLIENT §4). The person's own Elanous names the hashes of the tickets it gave out, over its
// already authenticated line; the relay lets such a ticket open one line to that same computer and to nothing else. It is no member token: it reads
// no account, opens no page and says nothing about rights. Those are decided by the device door at the person's computer, inside the sealed line.
import { createHash } from "node:crypto";

export const DEVICE_LINE_PROTOCOL = "elanous-device-1";
export const DEVICE_TICKETS_CAPABILITY = "device-tickets-v1";
/** Of the lines one computer may have, so that the owner's own web chat always finds room. */
export const DEVICE_LINES_MOST = 4; // not-policy: half of the relay's fixed number of lines
const TICKETS_MOST = 32; // not-policy: more than one home's devices; the list fits the host's control message
const TICKET_LIVES_MOST_MS = 24 * 60 * 60_000; // not-policy: a computer that stays connected names them again

export interface DeviceTicket { readonly hash: string; readonly until: number; /** Worth one line only. */ readonly once?: boolean }

export const deviceTicketHash = (ticket: string): string => createHash("sha256").update(ticket).digest("base64url");

/** What the browser offers in the WebSocket header, or undefined when this is no device. */
export const offeredDeviceTicket = (req: Request): string | undefined =>
  req.headers.get("sec-websocket-protocol")?.split(",").map((v) => v.trim()).find((v) => /^edt_[A-Za-z0-9_-]{43}$/.test(v));

/** The whole list at once: what is not named any more is not admitted any more. Null = not such a list. */
export function readDeviceTickets(value: unknown, now: number): Map<string, DeviceTicket> | null {
  if (!Array.isArray(value) || value.length > TICKETS_MOST) return null;
  const out = new Map<string, DeviceTicket>();
  for (const one of value as unknown[]) {
    if (!Array.isArray(one)) return null;
    const [hash, until, once] = one as unknown[];
    if (typeof hash !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(hash) || typeof until !== "number" || !Number.isSafeInteger(until)) return null;
    if (until > now) out.set(hash, { hash, until: Math.min(until, now + TICKET_LIVES_MOST_MS), ...(once === 1 ? { once: true } : {}) });
  }
  return out;
}
export const writeDeviceTickets = (tickets: readonly DeviceTicket[]): unknown[] => tickets.map((t) => (t.once ? [t.hash, t.until, 1] : [t.hash, t.until]));

/** True once for a one-time ticket, and true until its end for a standing one. */
export function useDeviceTicket(tickets: Map<string, DeviceTicket> | undefined, ticket: string, now: number): boolean {
  const hash = deviceTicketHash(ticket), kept = tickets?.get(hash);
  if (!kept) return false;
  if (kept.once || kept.until <= now) tickets!.delete(hash);
  return kept.until > now;
}
