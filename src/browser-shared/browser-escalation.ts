import policy from '../../graphs/policies/browser-escalation.yaml';
import { debug } from '../debug/log.js';

export type BrowserStage = 'fetch' | 'recipe' | 'selfHeal' | 'agent' | 'handoff';
export type BrowserAttempt = {
  status: 'done' | 'retryable' | 'blocked';
  /** Opaque continuation owned by the actor; never restart completed write steps. */
  continuation?: unknown;
  value?: unknown;
  /** With `blocked`: what the person is asked to do, instead of the ladder's own reasons. */
  ask?: string;
};
export interface BrowserTask { url: string; goal: string; readOnly: boolean }
export interface BrowserTaskEffects {
  /** A trusted, already validated recipe bound to this task, or null for an unknown task. */
  recipe: null | {
    replay(task: BrowserTask): Promise<BrowserAttempt>;
    selfHeal(task: BrowserTask, failed: BrowserAttempt): Promise<BrowserAttempt>;
  };
  /** Uses the current page/continuation. Must preserve readOnly and existing consent gates. */
  explore(task: BrowserTask, failed?: BrowserAttempt): Promise<BrowserAttempt>;
}
export interface BrowserLadderPorts extends BrowserTaskEffects {
  fetch(task: BrowserTask): Promise<BrowserAttempt>;
  handoff(task: BrowserTask, rows: readonly BrowserChoice[], ask?: string): Promise<unknown>;
}
export interface BrowserChoice { stage: BrowserStage; reason: string; outcome: BrowserAttempt['status'] | 'handed-off' | 'handoff-failed' }

/** Task execution entry: each selected rung invokes its real effect, never a shadow probe.
 * Only an explicitly retryable result permits another actor. Unknown failures stop at a person.
 * The caller owns recipe validation, continuation and action consent; this controller owns order and budget.
 */
export async function runBrowserEscalation(task: BrowserTask, ports: BrowserLadderPorts) {
  const rows: BrowserChoice[] = [];
  const record = (row: BrowserChoice) => {
    rows.push(row);
    debug.log('browser.escalation', 'choice', { ...row });
  };
  const attempt = async (stage: BrowserStage, reason: string, work: () => Promise<BrowserAttempt>) => {
    let result: BrowserAttempt;
    try {
      result = await work();
      if (!result || !['done', 'retryable', 'blocked'].includes(result.status)) result = { status: 'blocked' };
    } catch { result = { status: 'blocked' }; }
    record({ stage, reason, outcome: result.status });
    return result;
  };
  const handoff = async (reason: string, ask?: string) => {
    // Record the selection before invoking the human door so its card has the full chain.
    const row: BrowserChoice = { stage: 'handoff', reason, outcome: 'handoff-failed' };
    rows.push(row);
    let value: unknown;
    try {
      value = await ports.handoff(task, rows.map(r => ({ ...r })), ask);
      if ((value as { ok?: unknown } | null)?.ok === true) row.outcome = 'handed-off';
    } catch { /* Do not report a failed human door as delivered. */ }
    debug.log('browser.escalation', 'choice', { ...row });
    return { status: 'needs-human' as const, value, rows };
  };
  let failed: BrowserAttempt | undefined;
  if (task.readOnly) {
    failed = await attempt('fetch', 'Read-only task: try fetching without a browser.', () => ports.fetch(task));
    if (failed.status === 'done') return { status: 'done' as const, value: failed.value, rows };
    if (failed.status === 'blocked') return handoff('Fetch encountered a wall or an uncertain outcome.');
  }
  if (ports.recipe) {
    const recipe = ports.recipe;
    failed = await attempt('recipe', 'A validated recipe is available: replay without a model.', () => recipe.replay(task));
    if (failed.status === 'done') return { status: 'done' as const, value: failed.value, rows };
    if (failed.status === 'blocked') return handoff('Recipe stopped at a wall or an uncertain action.', failed.ask);
    // Source: BROWSER-ESCALATION-LADDER contract; policy can disable healing, never raise its one-attempt ceiling.
    const configured = Number(policy.self_heal_attempts);
    const heals = Number.isFinite(configured) ? Math.max(0, Math.min(1, Math.floor(configured))) : 0;
    if (heals) {
      const mismatch = failed;
      failed = await attempt('selfHeal', 'Recipe mismatch: spend the single repair attempt on the remaining steps.', () => recipe.selfHeal(task, mismatch));
      if (failed.status === 'done') return { status: 'done' as const, value: failed.value, rows };
      if (failed.status === 'blocked') return handoff('Repair stopped at a wall or an uncertain action.', failed.ask);
    }
  }
  const previous = failed;
  failed = await attempt('agent', ports.recipe ? 'Recipe recovery exhausted: explore from the current state.' : 'No recipe is available: let the agent explore.',
    () => ports.explore(task, previous));
  if (failed.status === 'done') return { status: 'done' as const, value: failed.value, rows };
  return handoff('Agent exploration could not complete the task. Human action is required.');
}
