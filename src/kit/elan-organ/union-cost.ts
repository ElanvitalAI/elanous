/** Runtime pace is subscription member-minutes per wall hour, not vendor quota or a dollar estimate.
 * Missing worker measurements remain unknown, including lost attempts; never price them as free. */
export interface UnionCostRow {
  unit: string;
  attempt: number;
  billing: 'subscription' | 'credit' | 'unknown';
  minutes: number | null;
  gbHours: number | null;
  outcome: 'done' | 'failed' | 'unmeasured';
}
export function unionCostReceipt(input: readonly UnionCostRow[], elapsedMs: number) {
  const finite = (n: number | null) => n !== null && Number.isFinite(n) && n >= 0 ? n : null;
  const rows = input.map(r => ({ ...r, minutes: finite(r.minutes), gbHours: finite(r.gbHours),
    billing: r.billing === 'subscription' || r.billing === 'credit' ? r.billing : 'unknown' as const }));
  const subscription = rows.filter(r => r.billing === 'subscription');
  const measuredSubscriptionMinutes = subscription.reduce((sum, r) => sum + (r.minutes ?? 0), 0);
  const complete = rows.every(r => r.billing !== 'unknown' && r.minutes !== null);
  const wallHours = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs / 3_600_000 : null;
  const pace = complete && wallHours !== null ? measuredSubscriptionMinutes / wallHours : null;
  return { rows, complete, measuredSubscriptionMinutes,
    subscriptionMinutesPerWallHour: pace !== null && Number.isFinite(pace) ? pace : null,
    usd: null, quotaUsage: null,
    next: complete ? null : 'Collect missing worker billing and runtime measurements before comparing pace.' };
}
