// ELS-RIGHT-SIDETAB — the right side panel's size rules (graphs/policies/els-right-panel.yaml). A malformed pack throws,
// naming the field — no silent default (the attach app then keeps the panel off and says why).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface RightPanelPolicy {
  /** The main pane keeps at least this many columns (below it the panel is hidden whatever was asked). */
  readonly mainMinCols: number;
  readonly minCols: number;
  readonly maxCols: number;
  readonly defaultCols: number;
  /** Columns one ctrl+b < / > moves the border. */
  readonly resizeStepCols: number;
  /** tmux repeat-time: a bare < / > keeps resizing for this long after ctrl+b < / >. */
  readonly repeatMs: number;
}

export const rightPanelPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-right-panel.yaml');

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`els-right-panel policy: ${field} must be a positive integer`);
  return value;
}

export function parseRightPanelPolicy(text: string): RightPanelPolicy {
  const raw = parse(text) as { version?: unknown; right_panel?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-right-panel policy: version must be 1');
  const body = raw.right_panel ?? {};
  const policy = {
    mainMinCols: positiveInt(body.main_min_cols, 'right_panel.main_min_cols'),
    minCols: positiveInt(body.min_cols, 'right_panel.min_cols'),
    maxCols: positiveInt(body.max_cols, 'right_panel.max_cols'),
    defaultCols: positiveInt(body.default_cols, 'right_panel.default_cols'),
    resizeStepCols: positiveInt(body.resize_step_cols, 'right_panel.resize_step_cols'),
    repeatMs: positiveInt(body.repeat_ms, 'right_panel.repeat_ms'),
  };
  if (policy.minCols > policy.maxCols) throw new Error('els-right-panel policy: right_panel.min_cols must not exceed max_cols');
  return policy;
}

let cached: RightPanelPolicy | undefined;
export function loadRightPanelPolicy(path?: string): RightPanelPolicy {
  if (!path && cached) return cached;
  const file = path ?? rightPanelPolicyPath();
  if (!existsSync(file)) throw new Error(`els-right-panel policy missing: ${file}`);
  const policy = parseRightPanelPolicy(readFileSync(file, 'utf8'));
  if (!path) cached = policy;
  return policy;
}
