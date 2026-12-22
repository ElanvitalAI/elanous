import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/browser-friction.yaml';
import { debug } from '../debug/log.js';

/** Observation and proposed repair share one append: no detached candidate can outlive its evidence.
 * Candidates are suggestions only; approval and recipe regression checks remain in the live bridge. */
export function recordBrowserRecipeFriction(root: string, runId: string, name: string,
  outcome: string, evidence?: Readonly<Record<string, unknown>>) {
  const missing = Array.isArray(evidence?.events) && evidence.events.some(event => event?.type === 'dom-missing');
  if (outcome === 'done' && !missing) return undefined;
  const reason = missing ? 'dom-missing' : outcome === 'failed' ? 'recipe-failed'
    : outcome === 'rejected' ? 'recipe-rejected' : 'human-review';
  // Do not persist recipe text, targets, page data or exception messages.
  const recipe = createHash('sha256').update(name).digest('hex');
  const id = `BROWSER-REPAIR-${createHash('sha256').update(recipe + ':' + reason).digest('hex').toUpperCase()}`;
  const candidate = {
    id,
    title: missing ? 'Restore the recipe DOM action or review a polyfill' : 'Review and repair the stopped browser recipe',
    done: 'Replay the approved recipe with a regression scene that resolves this friction while preserving confirmation and credential boundaries.',
    source: `Recipe ${recipe}; reason ${reason}.`,
  };
  const row = { runId, recipe, reason, outcome, candidate };
  try {
    appendFileSync(join(root, policy.recipe_ledger), JSON.stringify(row) + '\n', { mode: 0o600 });
    debug.log('browser-recipe', 'friction-recorded', { runId, reason, candidate: id });
    return row;
  } catch {
    // Actions may already have happened. Report the missing evidence without retrying them.
    debug.log('browser-recipe', 'friction-write-failed', { runId, reason });
    return { error: 'Could not save recipe friction. Restore ledger access before retrying; browser actions were not repeated.' };
  }
}
