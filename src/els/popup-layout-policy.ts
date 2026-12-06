import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

let narrowColumns: number | undefined;
export function narrowPopup(columns: number): boolean {
  if (narrowColumns === undefined) {
    const policy = parse(readFileSync(new URL('../../graphs/policies/els-popup-terminal.yaml', import.meta.url), 'utf8')) as { narrow_columns: number };
    if (!Number.isSafeInteger(policy.narrow_columns) || policy.narrow_columns <= 0)
      throw new Error('els popup terminal policy: narrow_columns must be a positive integer');
    narrowColumns = policy.narrow_columns;
  }
  return columns <= narrowColumns;
}
