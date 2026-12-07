import defaultPack from '../../../graphs/policies/pod-budget-gate.yaml';

export interface PodBudgetGatePolicy {
  readonly planningCodexWeeklyMaxUsedPercent: number;
}

/** Validate the bundled policy or an explicitly supplied decoded pack. */
export function loadPodBudgetGatePolicy(pack: unknown = defaultPack): PodBudgetGatePolicy {
  const ceiling = pack && typeof pack === 'object' && !Array.isArray(pack)
    && Object.prototype.hasOwnProperty.call(pack, 'planning_codex_weekly_ceiling_percent')
    ? (pack as Record<string, unknown>).planning_codex_weekly_ceiling_percent
    : undefined;
  if (typeof ceiling !== 'number' || !Number.isFinite(ceiling) || ceiling < 0 || ceiling > 100) {
    throw new Error('Invalid pod budget gate policy pack. planning_codex_weekly_ceiling_percent must be a number from 0 to 100.');
  }
  return { planningCodexWeeklyMaxUsedPercent: ceiling };
}
