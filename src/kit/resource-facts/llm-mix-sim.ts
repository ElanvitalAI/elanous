// LLM-SUBSCRIPTION-PACING sim world (pure · no IO): a 7-day week of hourly demand over subscription windows — the mix.yaml pace
// rules decide each hour's split. Used by llm-mix.sim.test.ts (literal expectations) and `eln llm policy show`-free proofs.
import { effectiveMix, paceOf, paceRowsWithBudgets, payerFactors, type MixPolicy, type PaceRow, type UsageRowWithDaily } from './llm-mix.js';

export interface SimWindow { readonly id: string; readonly capPercent: number; readonly windowHours: number; readonly endHour: number; readonly usedAtStart: number; readonly unitsPerPercent: number }
export interface SimResult {
  /** id → hour the cap was reached while the window was still open (null = never) — per window instance `<id>#<n>`. */
  readonly capHitBeforeEnd: Readonly<Record<string, number | null>>;
  /** `<id>#<n>` → cap − used at that window's end (percent points), for windows that ended inside the sim (and the open ones at the sim end). */
  readonly leftAtEnd: Readonly<Record<string, number>>;
  /** units sent to the prepaid sink (OpenRouter) */
  readonly prepaidUnits: number;
  readonly servedUnits: number;
  readonly demandUnits: number;
  /** hourly used % per account at hour 24·k (k = 1..7) */
  readonly daily: ReadonlyArray<Readonly<Record<string, number>>>;
  /** hourly OpenRouter trace (only populated when `prepaid` config is supplied). */
  readonly hourlyPrepaid?: ReadonlyArray<{ readonly hour: number; readonly state: string; readonly factor: number; readonly sharePercent: number; readonly balanceUsd: number; readonly spentTodayUsd: number }>;
}

/** Pure: run `hours` hours. `demand(h)` = units wanted in hour h · `base` = the use's base mix (member → %) · members map to
 *  payers by policy.payers; a payer with several accounts sends its share to its lowest-pace open account (the llm-accounts
 *  route rule); the prepaid member (payer `openrouter`) takes its share plus anything a window cannot take. */
export function simulateWeek(input: { policy: MixPolicy; base: Readonly<Record<string, number>>; windows: readonly SimWindow[]; demand: (h: number) => number; hours: number; opPhase?: string | null; useDated?: boolean }): SimResult {
  return simulatePrepaidWeek(input);
}

export interface SimPrepaidConfig {
  readonly id?: string;
  readonly dailyCreditBudget: number;
  readonly creditFloor: number;
  readonly initialBalanceUsd: number;
  readonly spentAtStartUsd?: number;
  readonly usdPerUnit?: number;
}

/** Shared simulation loop over hourly demand with optional OpenRouter daily budget/floor tracking. */
export function simulatePrepaidWeek(input: { policy: MixPolicy; base: Readonly<Record<string, number>>; windows: readonly SimWindow[]; demand: (h: number) => number; hours: number; opPhase?: string | null; useDated?: boolean; prepaid?: SimPrepaidConfig }): SimResult {
  const HOUR_MS = 3_600_000;
  const H = HOUR_MS;
  const t0 = Date.UTC(2026, 11, 2, 0, 0, 0); // not-policy: the sim clock origin (any fixed instant)
  const st = input.windows.map(w => ({ w, used: w.usedAtStart, end: w.endHour, n: 0 }));
  const capHit: Record<string, number | null> = {};
  const left: Record<string, number> = {};
  const daily: Record<string, number>[] = [];
  const hourlyPrepaid: Array<{ hour: number; state: string; factor: number; sharePercent: number; balanceUsd: number; spentTodayUsd: number }> = [];
  let prepaid = 0; let served = 0; let demandUnits = 0;
  let balanceUsd = input.prepaid?.initialBalanceUsd ?? 0;
  let spentTodayUsd = input.prepaid?.spentAtStartUsd ?? 0;
  const prepaidId = input.prepaid?.id ?? 'openrouter:default';
  const [prepaidProvider = 'openrouter', prepaidAccount = 'default'] = prepaidId.split(':');
  const usdPerUnit = input.prepaid?.usdPerUnit ?? 1;
  for (const s of st) capHit[`${s.w.id}#0`] = null;
  for (let h = 0; h < input.hours; h++) {
    // window resets at its end; daily prepaid spend resets at midnight UTC
    for (const s of st) if (h >= s.end) { left[`${s.w.id}#${s.n}`] = Math.round((s.w.capPercent - s.used) * 10) / 10; s.n += 1; s.used = 0; s.end += s.w.windowHours; capHit[`${s.w.id}#${s.n}`] = null; }
    if (h > 0 && h % 24 === 0) spentTodayUsd = 0;
    const nowMs = t0 + h * H;
    const rows: PaceRow[] = st.map(s => paceOf({ id: s.w.id, usedPercent: s.used, capPercent: s.w.capPercent, windowMs: s.w.windowHours * H, endMs: t0 + s.end * H, nowMs }, input.policy.pacing, input.policy.adjust));
    if (input.prepaid) {
      const snapRow: UsageRowWithDaily = { provider: prepaidProvider, account: prepaidAccount, usedPercent: null, leftUsd: balanceUsd, spentTodayUsd, status: 'ok' };
      const dailyRows = paceRowsWithBudgets([snapRow], { [prepaidId]: null }, input.policy, nowMs, nowMs, { [prepaidId]: { dailyCreditBudget: input.prepaid.dailyCreditBudget, creditFloor: input.prepaid.creditFloor } });
      rows.push(...dailyRows);
    }
    const factors = payerFactors(rows, input.policy, input.opPhase ?? null, input.useDated ? nowMs : undefined);
    const eff = effectiveMix(input.base, input.policy, factors);
    const d = input.demand(h);
    demandUnits += d;
    for (const [member, pct] of Object.entries(eff)) {
      let want = d * pct / 100;
      const payer = input.policy.payers[member] ?? member;
      if (payer === 'openrouter') {
        prepaid += want; served += want;
        const spent = want * usdPerUnit;
        spentTodayUsd += spent; balanceUsd = Math.max(0, balanceUsd - spent);
        continue;
      }
      // the payer's open accounts, lowest pace first
      const open = st.map((s, i) => ({ s, r: rows[i]! })).filter(x => x.s.w.id.split(':')[0] === payer && x.s.used < x.s.w.capPercent)
        .sort((a, b) => (a.r.pace ?? 0) - (b.r.pace ?? 0) || a.s.w.id.localeCompare(b.s.w.id));
      for (const { s } of open) {
        if (want <= 0) break;
        const room = (s.w.capPercent - s.used) * s.w.unitsPerPercent;
        const take = Math.min(room, want);
        s.used += take / s.w.unitsPerPercent; want -= take; served += take;
        if (s.used >= s.w.capPercent - 1e-9 && capHit[`${s.w.id}#${s.n}`] === null && h + 1 < s.end) capHit[`${s.w.id}#${s.n}`] = h + 1;
      }
      if (want > 0) {
        prepaid += want; served += want;
        const spent = want * usdPerUnit;
        spentTodayUsd += spent; balanceUsd = Math.max(0, balanceUsd - spent);
      }
    }
    if (input.prepaid) {
      const orRow = rows.find(r => r.provider === prepaidProvider);
      const orShare = Object.entries(eff).filter(([m]) => (input.policy.payers[m] ?? m) === prepaidProvider).reduce((a, [, p]) => a + p, 0);
      hourlyPrepaid.push({ hour: h, state: orRow?.state ?? 'unknown', factor: factors[prepaidProvider] ?? 1, sharePercent: Math.round(orShare * 10) / 10, balanceUsd: Math.round(balanceUsd * 100) / 100, spentTodayUsd: Math.round(spentTodayUsd * 100) / 100 });
    }
    if ((h + 1) % 24 === 0) daily.push(Object.fromEntries(st.map(s => [s.w.id, Math.round(s.used * 10) / 10])));
  }
  for (const s of st) left[`${s.w.id}#${s.n}`] ??= Math.round((s.w.capPercent - s.used) * 10) / 10;
  return { capHitBeforeEnd: capHit, leftAtEnd: left, prepaidUnits: Math.round(prepaid), servedUnits: Math.round(served), demandUnits: Math.round(demandUnits), daily, ...(input.prepaid ? { hourlyPrepaid } : {}) };
}
