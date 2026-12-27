// Kept apart from policy.ts: the studio-mcp bundle carries client.ts but leaves policy.ts out (its build-host paths).
/** CLASS-REDEEM-ANSWER-LOST — `redeem.timeout_ms`, kept inside 5 s … 2 min (a wrong value never means «wait for ever»). */
export function redeemTimeoutMs(raw: unknown): number {
  const n = Number(((raw && typeof raw === 'object' ? raw : {}) as Record<string, any>).redeem?.timeout_ms);
  return Number.isFinite(n) && n > 0 ? Math.min(120_000, Math.max(5_000, Math.round(n))) : 45_000;
}
