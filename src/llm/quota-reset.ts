// ACP-PARITY-RESUME-RESET — one reader for «when does this exhausted subscription window open again», shared by the ACP
// failure classifier (src/acp/acp-hand-event-adapter.ts classifyHandFailure → AcpLlmError.resetAt), the Next TUI failure
// line (src/tui/core/next-public-reply.ts — the reset time a hand's screen shows) and the hand-tab resume ladder
// (src/kit/tab-health — reads that screen). Pure: no I/O, no clock of its own.

/** Wording that means «the subscription / rate window is used up» (ACP, native CLIs and the HTTP providers alike). */
export const QUOTA_WORDING = /RESOURCE_EXHAUSTED|quota|rate[ _-]?limit|\b429\b|usage limit|subscription limit|too many requests|limit reached/i;

export function isQuotaWording(text: string | null | undefined): boolean {
  return !!text && QUOTA_WORDING.test(text);
}

const UNIT_MS: Readonly<Record<string, number>> = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }; // not-policy: unit conversion

/** The reset instant (ISO) a message names: an absolute ISO timestamp, or «retry / reset / try again … in N s|min|h|d»
 *  (several parts add up: «2 hours 5 minutes»). Wall-clock words without a date or zone («resets 3pm») are not guessed. */
export function parseResetAt(message: string, now: Date): string | undefined {
  const iso = message.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/);
  if (iso && Number.isFinite(Date.parse(iso[1]!))) return new Date(Date.parse(iso[1]!)).toISOString();
  const head = message.match(/(?:retry|reset|resets|try again)[^0-9]{0,24}((?:\d+(?:\.\d+)?\s*(?:d(?:ays?)?|h(?:ours?|rs?)?|m(?:in(?:ute)?s?)?|s(?:ec(?:ond)?s?)?)(?![a-z])[\s,and]*)+)/i);
  if (!head) return undefined;
  let ms = 0;
  for (const part of head[1]!.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += Number(part[1]) * UNIT_MS[part[2]!.toLowerCase()]!;
  return ms > 0 ? new Date(now.getTime() + Math.round(ms)).toISOString() : undefined;
}

/** The start of a provider-reported window that contains the observation time. */
export function activeQuotaWindowStart(start: string | null, end: string | null, now: number): number | undefined {
  if (start === null || end === null) return undefined;
  const from = Date.parse(start);
  const until = Date.parse(end);
  return Number.isFinite(from) && Number.isFinite(until) && from <= now && now < until ? from : undefined;
}
