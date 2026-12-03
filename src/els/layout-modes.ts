// ELS-LAYOUT-MODES (대표 12-03 18:3x) — how the els screen modes combine, as ONE declared table (graphs/policies/
// els-layout-modes.yaml) and ONE resolver. The attach app asks `resolveLayoutModes` before a right-click and a split; it keeps
// no combination rules of its own. A malformed pack throws, naming the field (the app then keeps the split menu off and says so).

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export * from './layout-modes-core.js';
import { parseLayoutModes, type LayoutModesTable } from './layout-modes-core.js';

export const layoutModesPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-layout-modes.yaml');

let cached: LayoutModesTable | undefined;
export function loadLayoutModes(path?: string): LayoutModesTable {
  if (!path && cached) return cached;
  const file = path ?? layoutModesPath();
  if (!existsSync(file)) throw new Error(`els-layout-modes policy missing: ${file}`);
  const table = parseLayoutModes(readFileSync(file, 'utf8'));
  if (!path) cached = table;
  return table;
}
