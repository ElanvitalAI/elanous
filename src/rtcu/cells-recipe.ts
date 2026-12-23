// SKYDIVE-CELLS-RECIPE — a list the person approved and that was typed to the end is kept, so the same request in the same file needs no model.
// It replaces only the model: the list is checked again, shown on a new start card, and typed only into empty cells of the approved window.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../debug/secret-redaction.js';
import { checkCells, type CellRules, type CellsPlan } from './cells-plan.js';

export interface CellsRequest { readonly app: string; readonly say: string; /** Window title: another file or tab is another recipe. */ readonly title: string }

const mac = (key: string, purpose: string, value: unknown) => createHmac('sha256', key).update(`skydive-cells/v1\0${purpose}\0${JSON.stringify(value)}`).digest('hex');
const nameOf = (key: string, r: CellsRequest) => mac(key, 'name', [r.app, r.say.trim(), r.title.replace(/^\*/, '')]);
const fileOf = (root: string, name: string) => join(root, 'computer-use', 'cells-recipes', `${name}.json`);

/** Null when there is none, or it was edited, copied from another request, or no longer passes today's cell rules. */
export function loadCellsRecipe(root: string, key: string | undefined, request: CellsRequest, rules: CellRules): CellsPlan | null {
  if (!key) return null;
  const name = nameOf(key, request);
  try {
    const { rows, sig } = JSON.parse(readFileSync(fileOf(root, name), 'utf8')) as { rows?: unknown; sig?: unknown };
    const want = Buffer.from(mac(key, 'list', [name, rows])), got = Buffer.from(String(sig));
    if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
    const checked = checkCells(JSON.stringify({ rows }), request.say, rules);
    return checked.ok ? checked.plan : null;
  } catch { return null; }
}

/** False without a signing key, or when the request or the list holds something that reads as a secret. */
export function saveCellsRecipe(root: string, key: string | undefined, request: CellsRequest, rows: CellsPlan['rows']): boolean {
  if (!key || [request.say, ...rows.flat()].some(text => redactSecretText(text) !== text)) return false;
  const name = nameOf(key, request);
  mkdirSync(join(root, 'computer-use', 'cells-recipes'), { recursive: true, mode: 0o700 });
  writeFileSync(fileOf(root, name), `${JSON.stringify({ schema: 'cells-recipe@1', rows, sig: mac(key, 'list', [name, rows]) })}\n`, { mode: 0o600 });
  return true;
}
