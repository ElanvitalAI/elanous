/**
 * SHELL-CLOCK-ONE (0.4.4 · WORKER-UNIFY §6-4) — the one background-detach budget. The numbers live only in
 * `graphs/policies/background-budget.yaml`; this module reads them once (bundled by Bun's YAML import, so `bun build`
 * carries the policy into dist) and refuses a malformed file loudly instead of inventing a second definition.
 * Callers: turn-capsule/contract.ts (CAPSULE_SYNC_CAP_MS · SHELL_SYNC_CAP_MS) → shell-capsule · agent · call-lifecycle ·
 * shell-runner/registry.
 */
import policy from '../../graphs/policies/background-budget.yaml';

export interface LegacyClockRow {
  readonly path: string;
  readonly symbol: string;
  readonly expires: string;
  readonly reason: string;
}

export interface BackgroundBudget {
  /** Agent and every non-shell capsule. */
  readonly defaultMs: number;
  /** RunShell · Bash · the ShellRegistry flip. */
  readonly shellMs: number;
  readonly legacyFallbacks: readonly LegacyClockRow[];
}

const positive = (value: unknown, key: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
    throw new Error(`graphs/policies/background-budget.yaml: budget_ms.${key} must be a positive number of ms`);
  return value;
};

/** Pure: validate the parsed policy document. */
export function parseBackgroundBudget(raw: unknown): BackgroundBudget {
  const doc = (raw ?? {}) as Record<string, unknown>;
  const budget = (doc.budget_ms ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(doc.legacy_fallbacks) ? doc.legacy_fallbacks : [];
  return {
    defaultMs: positive(budget.default, 'default'),
    shellMs: positive(budget.shell, 'shell'),
    legacyFallbacks: rows.map((row) => {
      const r = (row ?? {}) as Record<string, unknown>;
      return { path: String(r.path ?? ''), symbol: String(r.symbol ?? ''), expires: r.expires instanceof Date ? r.expires.toISOString().slice(0, 10) : String(r.expires ?? ''), reason: String(r.reason ?? '') };
    }),
  };
}

export const BACKGROUND_BUDGET: BackgroundBudget = parseBackgroundBudget(policy);
