// BODY-READS-A-FRESH-LINE: a body that calls Codex itself watches its own account. Observe: every answer carries the account's used percent in its
// headers, kept where rotation reads it. Decide: at subscription_cap_percent the next answer is not started, because past 100 % the server goes on
// and bills credits. Not known: asked once; no answer to that ends this body only, and nothing is written that another body would read.
import { readQuotaSignalSnapshot, writeQuotaSignal, type QuotaSignalStorageOpts } from '../budget/codex-reset-credit-state.js';
import { debug } from '../debug/log.js';
import { loadLlmAccountPack } from '../kit/resource-facts/llm-accounts.js';
import { SpendPolicyStopError } from '../llm/spend-policy-stream.js';

const USAGE_URL = 'https://chatgpt.com/backend-api/wham/usage';
const USAGE_TIMEOUT_MS = 15_000; // not-policy: transport safety · one small read that answers in under a second

export interface CodexUsageRead { readonly usedPercent: number; readonly resetsAtMs?: number; readonly balance?: number; readonly hasCredits?: boolean }
export interface CodexCaller {
  readonly account: string; readonly home: string | undefined; readonly headers: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof fetch; readonly storage?: QuotaSignalStorageOpts;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? n : undefined;
};
const read = (windows: ReadonlyArray<{ used: unknown; resetAtSec: unknown }>, balance: unknown, has: unknown): CodexUsageRead | null => {
  const known = windows.flatMap(w => { const used = num(w.used); return used === undefined ? [] : [{ used, reset: num(w.resetAtSec) }]; }).sort((a, b) => b.used - a.used)[0];
  // The first window is the subscription's own. Without it the other one alone (0 % on every account seen) would wipe out a number that was known.
  if (!known || num(windows[0]?.used) === undefined) return null;
  const credits = num(balance), hasCredits = typeof has === 'boolean' ? has : typeof has === 'string' ? has.toLowerCase() === 'true' : undefined;
  return { usedPercent: known.used, ...(known.reset ? { resetsAtMs: known.reset * 1000 } : {}), ...(credits === undefined ? {} : { balance: credits }), ...(hasCredits === undefined ? {} : { hasCredits }) };
};

/** What an answer says of its account · null = it says nothing. */
export function codexUsageFromHeaders(h: Headers | undefined): CodexUsageRead | null {
  const w = (n: string) => ({ used: h?.get(`x-codex-${n}-used-percent`), resetAtSec: h?.get(`x-codex-${n}-reset-at`) });
  return read([w('primary'), w('secondary')], h?.get('x-codex-credits-balance'), h?.get('x-codex-credits-has-credits') ?? undefined);
}

const keep = (c: Pick<CodexCaller, 'home' | 'storage'>, u: CodexUsageRead): void => {
  if (c.home) writeQuotaSignal(undefined, u.usedPercent, c.home, c.storage, { balance: u.balance, hasCredits: u.hasCredits }, { resetsAtMs: u.resetsAtMs });
};

/** Every answer: its account's numbers, for this body's next answer and for the others on this host. */
export function noteCodexAnswer(c: Pick<CodexCaller, 'home' | 'storage'>, h: Headers | undefined): void {
  const u = codexUsageFromHeaders(h);
  if (u) keep(c, u);
}

async function ask(c: CodexCaller): Promise<CodexUsageRead | null> {
  try {
    const r = await (c.fetchImpl ?? fetch)(USAGE_URL, { headers: { ...c.headers }, signal: AbortSignal.timeout(USAGE_TIMEOUT_MS) });
    if (!r.ok) return null;
    const j = await r.json() as { rate_limit?: Record<string, { used_percent?: unknown; reset_at?: unknown } | null>; credits?: { balance?: unknown; has_credits?: unknown } | null };
    return read([j.rate_limit?.primary_window, j.rate_limit?.secondary_window].map(w => ({ used: w?.used_percent, resetAtSec: w?.reset_at })), j.credits?.balance, j.credits?.has_credits);
  } catch { return null; }
}

/** Before every new answer. Throws when the account is at its line, or when nobody can say. An account that may bill credits here is not judged: rotation decides on it. */
export async function assertCodexBelowLine(c: CodexCaller): Promise<void> {
  const row = loadLlmAccountPack().pack?.providers['openai-codex']?.accounts[c.account], line = row?.capPercent ?? null;
  if (!row || line === null || row.credits !== false) return;
  let used: number | undefined;
  try { const s = c.home ? readQuotaSignalSnapshot(Date.now(), c.home, c.storage) : undefined; used = s?.reached ? 100 : s?.usedPercent; } catch { /* unreadable = not known */ }
  if (used === undefined) {
    const u = await ask(c);
    debug.log('oauth.codex-line', 'asked', { account: c.account, usedPercent: u?.usedPercent ?? null });
    if (!u) throw new SpendPolicyStopError(`codex-line-unknown: nobody could say how much of ${c.account} is used, so this body stopped before its next answer`);
    keep(c, u); used = u.usedPercent;
  }
  if (used < line) return;
  debug.log('oauth.codex-line', 'at-line', { account: c.account, usedPercent: used, line }, { level: 'warn' });
  throw new SpendPolicyStopError(`account-at-line: ${c.account} is at ${used}% (line ${line}%), so this body stopped before its paid credits`);
}
