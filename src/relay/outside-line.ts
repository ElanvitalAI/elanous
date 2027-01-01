// OUTSIDE-LINE — a browser far away gets one raw line to a computer whose owner switched «open terminals from outside» on, and to nothing else there.
// S: the relay joins people to their computers and demands a member's sign-in for it. C: on a computer that is not theirs nobody should sign in with an
// account. Q: how does such a line get in without opening the relay? A: the computer itself says over its proved connection that its door is on; then the
// relay carries closed bytes to that door alone. Who may see a terminal is decided there, by a finger. Here only numbers are counted, and nothing is kept.
import policy from "../../graphs/policies/outside-terminal.yaml";

export const OUTSIDE_LINE_CAPABILITY = "outside-line-v1";
export const OUTSIDE_LINE_PATH = "/outside-terminal";
export const OUTSIDE_PAGE_ORIGIN = new URL(policy.page_origin).origin;
export const outsideLimits = policy.lines;
/** The codes the page reads. An unknown name, a sleeping computer and a closed door are the same one. */
export const NOT_OPEN = 4404, TOO_MANY = 4429;

/** One line. `verdict`: decided when it comes, told to the page only after the common wait. */
export interface OutsideLine { readonly visitor: string; readonly handle: string; verdict: "open" | "not-open" | "too-many"; /** The computer said that a finger opened it. */ known: boolean; /** Counted as waiting. */ waits?: boolean; timer?: ReturnType<typeof setTimeout> }

/** `<handle>.elanous.app` → the handle, else undefined. */
export function outsideHandle(host: string, domain: string | undefined): string | undefined {
  if (!domain || !host.endsWith(`.${domain}`)) return undefined;
  const handle = host.slice(0, -domain.length - 1);
  return /^[a-z0-9](?:[a-z0-9-]{0,18}[a-z0-9])?$/.test(handle) && !handle.includes("--") ? handle : undefined;
}
/** This word of ours leads to the common page and can be nobody's name. */
export const COMMON_NAME = "terminal";
/** The way in that a person can remember. The same for every name, so it says nothing about anybody. */
export const outsidePageFor = (handle: string): Response =>
  new Response(null, { status: 302, headers: { location: `${OUTSIDE_PAGE_ORIGIN}/${handle === COMMON_NAME ? "" : `#h=${handle}`}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });

/** Counts the lines of each visitor. Addresses stay in memory for one minute, or as long as a line of theirs waits. */
export function createOutsideCounter(limits = outsideLimits) {
  let minute = 0;
  const came = new Map<string, number>(), waiting = new Map<string, number>();
  return {
    /** False: this visitor has too many. Every try counts, also a refused one. */
    come(visitor: string, now: number): boolean {
      const at = Math.floor(now / 60_000);
      if (at !== minute) { minute = at; came.clear(); }
      const mine = (came.get(visitor) ?? 0) + 1;
      if (mine === 1 && came.size >= limits.visitors_counted) return false;
      came.set(visitor, mine);
      return mine <= limits.new_a_minute && (waiting.get(visitor) ?? 0) < limits.waiting_a_visitor;
    },
    wait(visitor: string): void { waiting.set(visitor, (waiting.get(visitor) ?? 0) + 1); },
    done(visitor: string): void { const left = (waiting.get(visitor) ?? 1) - 1; if (left > 0) waiting.set(visitor, left); else waiting.delete(visitor); },
    /** A line that a right finger or a right coming-back opened was no guess, so it does not count: a bad network locks nobody out. */
    opened(visitor: string): void { const mine = came.get(visitor); if (mine !== undefined && mine > 0) came.set(visitor, mine - 1); },
    get waiting(): number { return waiting.size; },
  };
}

/** Is there room at this computer? */
export function roomForOutside(lines: Iterable<OutsideLine | undefined>, limits = outsideLimits): boolean {
  let waiting = 0, open = 0;
  for (const line of lines) if (line) { if (line.known) open++; else waiting++; }
  return waiting < limits.waiting_a_computer && open < limits.open_a_computer + 1; // one more, because a line that comes back replaces the one before it
}

/** What a computer says about its door: `door` on or off, `known` after a finger, `close` one line. */
export type OutsideSaid = { readonly kind: "door"; readonly on: boolean } | { readonly kind: "known"; readonly clientId: number } | { readonly kind: "close"; readonly clientId: number; readonly code: number };
export function readOutsideSaid(value: { type?: unknown; on?: unknown; clientId?: unknown; code?: unknown }): OutsideSaid | undefined {
  if (value.type === "outside-door" && typeof value.on === "boolean") return { kind: "door", on: value.on };
  if (typeof value.clientId !== "number" || !Number.isSafeInteger(value.clientId)) return undefined;
  if (value.type === "outside-line-known") return { kind: "known", clientId: value.clientId };
  if (value.type === "outside-line-close") return { kind: "close", clientId: value.clientId, code: value.code === 4401 || value.code === TOO_MANY ? value.code : 1000 };
  return undefined;
}
