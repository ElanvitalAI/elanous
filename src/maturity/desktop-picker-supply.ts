// DESKTOP-PICKER-SUPPLY-HINT (0.4.5 P1 · 대표 12-04 10:14 «picker supply hint» · 10:15 «Elanous is the FIRST picker
// recommendation») — when a person opens a pane, each launcher shows how much of its subscription window is left
// (GET /v1/usage rows), and the chooser recommends one. Pure: the Overview «New pane» chooser renders it, and the terminal
// split picker (#42640 TerminalPaneGrid) imports the same model once it lands.
//
// Rules:
//   - Elanous is listed first and is always the first recommendation: it routes each turn across the person's subscriptions.
//   - Among the subscription launchers, the one with the most left (not low) is «Most left».
//   - A launcher whose window is under `picker.low_percent` is «low» and names the launcher to use instead.
//   - A launcher with no reported window says so (never 100%).

import type { DesktopOverviewPolicy } from './desktop-overview';

export interface UsageRowFacts {
  readonly provider: string;
  readonly account?: string;
  readonly subscription: { readonly status: 'available'; readonly remainingPercent: number } | { readonly status: 'unavailable'; readonly reason?: string };
}

export interface PickerSupplyItem {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  /** Share left of the best account of this launcher's providers; null = no window reported (or not a subscription). */
  readonly percent: number | null;
  readonly low: boolean;
  /** The first recommendation (Elanous). */
  readonly recommended: boolean;
  /** The subscription launcher with the most left (not low). */
  readonly mostLeft: boolean;
  /** One line under the label (English product text). */
  readonly note: string;
}

export function pickerSupply(usage: readonly UsageRowFacts[] | null, policy: Pick<DesktopOverviewPolicy, 'picker'>): PickerSupplyItem[] {
  const left = (providers: readonly string[]): number | null => {
    let best: number | null = null;
    for (const row of usage ?? []) {
      if (!providers.includes(row.provider) || row.subscription.status !== 'available') continue;
      const p = row.subscription.remainingPercent;
      if (!Number.isFinite(p)) continue;
      const value = Math.max(0, Math.min(100, Math.round(p)));
      best = best === null ? value : Math.max(best, value);
    }
    return best;
  };
  const low = policy.picker.lowPercent;
  const rows = policy.picker.launchers.map((l) => ({ ...l, percent: l.providers.length > 0 ? left(l.providers) : null }));
  const candidates = rows.filter((r) => r.providers.length > 0 && r.percent !== null && r.percent >= low);
  const best = candidates.reduce<typeof rows[number] | null>((top, r) => (top === null || (r.percent ?? 0) > (top.percent ?? 0) ? r : top), null);
  return rows.map((r) => {
    const isLow = r.percent !== null && r.percent < low;
    const note = r.id === 'eln'
      ? 'Recommended — routes each turn across your subscriptions'
      : r.providers.length === 0
        ? 'No subscription used'
        : r.percent === null
          ? 'No usage reported'
          : isLow
            ? `${r.percent}% left — low${best && best.id !== r.id ? `, try ${best.label}` : ''}`
            : `${r.percent}% left${best?.id === r.id ? ' — most left' : ''}`;
    return { id: r.id, label: r.label, command: r.command, percent: r.percent, low: isLow, recommended: r.id === 'eln', mostLeft: best?.id === r.id, note };
  });
}
