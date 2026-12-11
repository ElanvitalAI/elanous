// CLOUD-INVENTORY-RECONCILE (0.4.12 · OP) — GUARDIAN's daily VM cost table, one row per inventory provider.
// A provider the census did not measure gets a row with null counts (unknown, never 0) and makes the table incomplete.
import type { CloudInstance } from '../resource-ledger/host-registry.js';

export interface DailyVmCostRow {
  readonly provider: string;
  readonly measured: boolean;
  readonly vms: number | null;
  readonly running: number | null;
  readonly usdPerDay: number | null;
}

export interface DailyVmCostReport {
  readonly at: string;
  readonly rows: readonly DailyVmCostRow[];
  readonly totalUsdPerDay: number;
  readonly complete: boolean;
  readonly text: string;
}

export interface DailyVmCostInput {
  readonly at: string;
  readonly providers: readonly string[];
  readonly instances: readonly CloudInstance[];
  readonly measured: readonly string[];
  /** States that still bill (host-registry.yaml reconcile.present_states). */
  readonly presentStates: readonly string[];
  /** Estimated cost per VM per day by provider, `default` for the rest (host-registry.yaml reconcile.remnant_usd_per_day). */
  readonly usdPerDay: Readonly<Record<string, number>>;
}

const cents = (n: number): number => Math.round(n * 100) / 100;

export function renderDailyVmCostReport(input: DailyVmCostInput): DailyVmCostReport {
  const rows: DailyVmCostRow[] = input.providers.map(provider => {
    if (!input.measured.includes(provider)) return { provider, measured: false, vms: null, running: null, usdPerDay: null };
    const present = input.instances.filter(i => i.provider === provider && input.presentStates.includes(i.state.toLowerCase()));
    const rate = input.usdPerDay[provider] ?? input.usdPerDay.default ?? 0;
    return { provider, measured: true, vms: present.length, running: present.filter(i => i.state.toLowerCase() === 'running').length, usdPerDay: cents(present.length * rate) };
  });
  const totalUsdPerDay = cents(rows.reduce((n, r) => n + (r.usdPerDay ?? 0), 0));
  const complete = rows.every(r => r.measured);
  const text = [`VM cost table ${input.at}${complete ? '' : ' (incomplete — unmeasured providers are unknown, not zero)'}`,
    ...rows.map(r => r.measured ? `${r.provider} · ${r.vms} VM · ${r.running} running · $${r.usdPerDay}/day` : `${r.provider} · unmeasured`),
    `total ≥ $${totalUsdPerDay}/day`].join('\n');
  return { at: input.at, rows, totalUsdPerDay, complete, text };
}
