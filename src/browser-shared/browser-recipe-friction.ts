import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/browser-friction.yaml';
import { debug } from '../debug/log.js';

/** Observation and proposed repair share one append: no detached candidate can outlive its evidence.
 * Candidates are suggestions only; approval and recipe regression checks remain in the live bridge. */
export function recordBrowserRecipeFriction(root: string, runId: string, name: string,
  outcome: string, evidence?: Readonly<Record<string, unknown>>) {
  const missingCount = Array.isArray(evidence?.events) ? evidence.events.filter(event => event?.type === 'dom-missing').length : 0;
  const reasons = Array<string>(missingCount).fill('dom-missing');
  if (outcome !== 'done') reasons.push(outcome === 'failed' ? 'recipe-failed'
    : outcome === 'rejected' ? 'recipe-rejected' : 'human-review');
  if (!reasons.length) return undefined;
  // Do not persist recipe text, targets, page data or exception messages.
  const recipe = createHash('sha256').update(name).digest('hex');
  const rows = reasons.map(reason => {
    const id = `BROWSER-REPAIR-${createHash('sha256').update(recipe + ':' + reason).digest('hex').toUpperCase()}`;
    const candidate = {
      id,
      title: reason === 'dom-missing' ? 'Restore the recipe DOM action or review a polyfill' : 'Review and repair the stopped browser recipe',
      done: 'Replay the approved recipe with a regression scene that resolves this friction while preserving confirmation and credential boundaries.',
      source: `Recipe ${recipe}; reason ${reason}.`,
    };
    return { runId, recipe, reason, outcome, candidate };
  });
  try {
    appendFileSync(join(root, policy.recipe_ledger), rows.map(row => JSON.stringify(row) + '\n').join(''), { mode: 0o600 });
    for (const row of rows) debug.log('browser-recipe', 'friction-recorded', { runId, reason: row.reason, candidate: row.candidate.id });
    return rows.length === 1 ? rows[0] : rows;
  } catch {
    // Actions may already have happened. Report the missing evidence without retrying them.
    debug.log('browser-recipe', 'friction-write-failed', { runId, reasons });
    return { error: 'Could not save recipe friction. Restore ledger access before retrying; browser actions were not repeated.' };
  }
}
