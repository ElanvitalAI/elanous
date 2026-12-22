import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRecipe } from '../browser-shared/recipe.js';
import { verifyRecipeBody } from '../browser-shared/recipe-signing.js';

export type Operation = 'print-spooler-restart' | 'network-adapter-reset';
export interface HelpdeskRecipe {
  schema: 'recipe@1'; kind: 'office'; name: string; revision: number;
  symptoms: string[];
  steps: [
    { phase: 'diagnose'; layer: 'api'; operation: 'cim-event-log'; finding: string },
    { phase: 'repair'; layer: 'api'; operation: Operation },
    { phase: 'confirm'; layer: 'screen'; operation: 'skydive'; expected: string },
  ];
}
const token = (s: unknown): s is string => typeof s === 'string' && /^[a-z][a-z0-9-]*$/.test(s);
export function parseHelpdeskRecipe(value: unknown, key?: string): HelpdeskRecipe | null {
  try {
    const { body, sig } = value as { body: HelpdeskRecipe; sig: unknown };
    readRecipe(body, 'office');
    if (!verifyRecipeBody(body, sig, key) || !token(body.name) || !Number.isSafeInteger(body.revision) || body.revision < 1
      || !Array.isArray(body.symptoms) || !body.symptoms.length
      || !body.symptoms.every(s => typeof s === 'string' && s.trim().length > 0)
      || !Array.isArray(body.steps) || body.steps.length !== 3) return null;
    const [d, r, c] = body.steps;
    if (d.phase !== 'diagnose' || d.layer !== 'api' || d.operation !== 'cim-event-log' || !token(d.finding)
      || r.phase !== 'repair' || r.layer !== 'api' || !['print-spooler-restart', 'network-adapter-reset'].includes(r.operation)
      || c.phase !== 'confirm' || c.layer !== 'screen' || c.operation !== 'skydive' || !token(c.expected)) return null;
    return body;
  } catch { return null; }
}
/** root is resolved by the authenticated user/org owner, never from a request body. */
export function helpdeskStore(root: string, key?: string) {
  const dir = join(root, 'recipes', 'office');
  return {
    recipes(): HelpdeskRecipe[] {
      try {
        return readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
          try { const r = parseHelpdeskRecipe(JSON.parse(readFileSync(join(dir, f), 'utf8')), key); return r ? [r] : []; }
          catch { return []; }
        });
      } catch { return []; }
    },
    receipt(row: { runId: string }): void {
      const receipts = join(root, 'receipts', 'office-helpdesk');
      mkdirSync(receipts, { recursive: true, mode: 0o700 });
      writeFileSync(join(receipts, row.runId + '.json'), JSON.stringify(row) + '\n', { flag: 'wx', mode: 0o600 });
    },
  };
}
