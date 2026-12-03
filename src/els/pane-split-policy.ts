// ELS-RIGHTCLICK-SPLIT — read graphs/policies/els-pane-split.yaml from disk (els / Node only). Split out of pane-split.ts so
// that file stays free of node: imports — the desktop PWA bundles it into the browser (DESKTOP-PANE-SPLIT).

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePaneSplitPolicy, type PaneSplitPolicy } from './pane-split.js';

export const paneSplitPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-pane-split.yaml');

let cached: PaneSplitPolicy | undefined;
export function loadPaneSplitPolicy(path?: string): PaneSplitPolicy {
  if (!path && cached) return cached;
  const file = path ?? paneSplitPolicyPath();
  if (!existsSync(file)) throw new Error(`els-pane-split policy missing: ${file}`);
  const policy = parsePaneSplitPolicy(readFileSync(file, 'utf8'));
  if (!path) cached = policy;
  return policy;
}
