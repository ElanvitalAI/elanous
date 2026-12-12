// The desktop observes renderer regions and native bounds. The catalogue owns the recipes.
// Treg gates the temporary repair. Readback resolves a case or leaves it open for desktop-debug. The readback is a fresh
// measurement taken after the repair (the renderer answers asynchronously), never the observation from before it.
import immunePack from '../../../graphs/policies/immune.yaml';
import { moveCase, noteCase, openCase, readCases } from '../case-ledger/index.js';
import { desktopLayoutFindings, type DesktopLayoutObservation } from '../../maturity/desktop-cell-layout.js';
import { checkTreatment, type TregPolicy } from './treg.js';

const policy = immunePack as TregPolicy & {
  desktop_layout_patrol: { case_sla_min: number; treatment_window_min: number };
  antigens: Array<{
    id: string; owner: string; door: string;
    first_aid: { action: string; grade: string; undo: string };
  }>;
};
const domain = 'immune-desktop';
type Finding = ReturnType<typeof desktopLayoutFindings>[number];

export async function runDesktopLayoutPatrol(input: {
  configDir: string;
  target: string;
  observation: DesktopLayoutObservation;
  /** Applies the first aid, then measures the layout again (renderer regions and native bounds). */
  restoreDefaults: () => DesktopLayoutObservation | Promise<DesktopLayoutObservation>;
  now: Date;
}) {
  const { configDir, target, observation, now } = input;
  const findings = desktopLayoutFindings(observation);
  const cases = readCases(configDir, domain).filter(row => row.meta.target === target);
  const previous = cases.filter(row => row.state !== 'resolved');
  const key = (finding: Finding) => `desktop.${finding.antigen}`;
  for (const row of previous) {
    if (!findings.some(finding => key(finding) === row.subject)) {
      moveCase(configDir, domain, row.id, 'resolved', { by: row.owner, why: 'layout readback is normal' }, now);
    }
  }
  const pending = findings.flatMap(finding => {
    const subject = key(finding);
    const recipe = policy.antigens.find(row => row.id === subject);
    if (!recipe) return [];
    const signature = { zone: 'desktop', antigen: finding.antigen, cause: finding.cause, target } as const;
    const why = finding.evidence.join(', ');
    const row = openCase(configDir, {
      domain, id: `${subject}:${target}`, subject, owner: recipe.owner, by: recipe.owner,
      slaMin: policy.desktop_layout_patrol.case_sla_min, why,
      meta: { target, signature, evidence: { observedAt: now.toISOString(), door: recipe.door, line: why, observation } },
    }, now);
    return row ? [{ row, recipe, signature }] : [];
  });
  const candidate = pending.find(({ row }) => row.state === 'detected' && !row.meta.signal);
  if (!candidate || pending.some(({ row }) => row.state === 'acting')) return { findings, restored: false };
  const { recipe } = candidate;
  if (recipe.first_aid.action !== 'restore-layout-defaults' || recipe.first_aid.grade !== 'auto') return { findings, restored: false };
  const treatment = { action: recipe.first_aid.action, target, undo: recipe.first_aid.undo, grade: 'auto' as const };
  const since = now.getTime() - policy.desktop_layout_patrol.treatment_window_min * 60_000;
  // One reset can treat several findings. Count each attempt once even if several cases record it.
  const attempts = new Set(cases.flatMap(row => row.history
    .filter(event => event.state === 'acting' && event.why === treatment.action && Date.parse(event.at) >= since)
    .map(event => event.at)));
  const context = {
    policy, owner: recipe.owner, target: { id: target, classes: [] },
    action: { id: 'restore-layout-defaults', destructive: false },
    priorInWindow: Array.from(attempts, () => treatment), priorInTick: 0,
  };
  const verdict = checkTreatment(treatment, context);
  if (!verdict.allow) {
    if (verdict.signal) for (const { row } of pending) {
      if (!row.meta.signal) noteCase(configDir, domain, row.id, {
        by: row.owner, why: verdict.reason, meta: { signal: verdict.signal },
      }, now);
    }
    return { findings, restored: false };
  }
  const acting = pending.filter(({ row, recipe }) => row.state === 'detected' && !row.meta.signal &&
    recipe.first_aid.action === treatment.action && recipe.first_aid.grade === treatment.grade).filter(({ row }) =>
    moveCase(configDir, domain, row.id, 'acting', { by: row.owner, why: treatment.action, meta: { treatment } }, now));
  if (!acting.length) return { findings, restored: false };
  let readback: Finding[];
  try { readback = desktopLayoutFindings(await input.restoreDefaults()); }
  catch { readback = findings; }
  for (const { row, signature: treatedAntigen } of acting) {
    const repeated = readback.find(finding => key(finding) === row.subject);
    if (repeated) {
      const guard = checkTreatment(treatment, {
        ...context, immediateOutcome: {
          treatment, treatedAntigen,
          observedAntigen: { ...treatedAntigen, antigen: repeated.antigen, cause: repeated.cause },
        },
      });
      const meta = { outcome: 'failure', ...(guard.signal ? { signal: guard.signal } : {}) };
      // Keep the acting case open for desktop-debug; the next patrol will not repeat the treatment.
      noteCase(configDir, domain, row.id, { by: row.owner, why: 'layout still abnormal after first aid', meta }, now);
    } else {
      moveCase(configDir, domain, row.id, 'resolved', { by: row.owner, why: 'layout readback is normal', meta: { outcome: 'success' } }, now);
    }
  }
  return { findings, restored: true };
}
