/** A successful observed browser action that can be reused for the same site. */
export interface BrowserTrajectoryStep {
  site: string;
  task: string;
  selector: string;
  outcome: 'success' | 'failure';
}

export interface SitePlaybookEntry {
  selector: string;
  source: 'trajectory' | 'human';
}

export type SitePlaybook = Record<string, Record<string, SitePlaybookEntry>>;

/** Distill successful observations; explicit human corrections always take precedence. */
export function distillSitePlaybook(
  trajectory: readonly BrowserTrajectoryStep[],
  corrections: readonly Omit<BrowserTrajectoryStep, 'outcome'>[] = [],
): SitePlaybook {
  const playbook: SitePlaybook = Object.create(null);
  for (const step of trajectory) {
    if (step.outcome !== 'success') continue;
    const site = playbook[step.site] ??= Object.create(null);
    site[step.task] = { selector: step.selector, source: 'trajectory' };
  }
  for (const correction of corrections) {
    const site = playbook[correction.site] ??= Object.create(null);
    site[correction.task] = { selector: correction.selector, source: 'human' };
  }
  return playbook;
}
