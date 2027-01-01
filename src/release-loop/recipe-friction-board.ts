import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/browser-friction.yaml';
import { redactSecretText } from '../debug/secret-redaction.js';
import { addItem, listChecklist, setItemIfSnapshot } from './checklist.js';

/** Replay the append-only ledger: board writes are idempotent, so a failed pass needs no cursor. */
export function projectRecipeFriction(root: string, version: string): { projected: number; failed: number } {
  let text: string;
  try { text = readFileSync(join(root, policy.recipe_ledger), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { projected: 0, failed: 0 }; throw error; }
  let projected = 0, failed = 0;
  // Ignore an incomplete final append; the next pass reads it again.
  for (const line of text.split('\n').slice(0, -1)) {
    try {
      const row = JSON.parse(line);
      if (typeof row.recipe !== 'string' || !/^[a-f0-9]{64}$/.test(row.recipe) ||
          !['dom-missing', 'recipe-failed', 'recipe-rejected', 'human-review'].includes(row.reason) || typeof row.runId !== 'string') throw new Error('Invalid friction row');
      const id = `BROWSER-REPAIR-${createHash('sha256').update(row.recipe + ':' + row.reason).digest('hex').toUpperCase()}`;
      if (row.candidate?.id !== id) throw new Error('Invalid friction candidate');
      // The ledger intentionally contains no recipe text. Never copy arbitrary candidate text from disk.
      const run = redactSecretText(row.runId.replace(/[\r\n]/g, ' ').slice(0, 500));
      const marker = `Run: ${run}`;
      const source = `browser-recipe-friction:${row.recipe}:${row.reason}`;
      const item = listChecklist(version).items.find(i => i.id === id);
      if (!item) {
        addItem(version, { id, title: 'Review and repair the stopped browser recipe', source,
          body: `Recipe: ${row.recipe}\nReason: ${row.reason}\n${marker}`,
          doneCriterion: 'Replay the approved recipe with a regression scene while preserving confirmation and credential boundaries.',
          dispatchKind: 'decision', disposition: 'block', origin: { by: 'generator', generator: 'browser-recipe-friction', purpose: 'work' } });
      } else {
        if (item.source !== source) throw new Error('Friction cell collision');
        const body = item.body ?? '';
        if (!body.split('\n').includes(marker)) setItemIfSnapshot(version, id, { body: `${body}\n${marker}` }, 'browser-recipe-friction',
          { title: item.title, status: item.status, evidence: item.evidence, body: item.body });
      }
      projected++;
    } catch { failed++; }
  }
  return { projected, failed };
}
