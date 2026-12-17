// BROWSER-AGENT-PLAYTEST-P2 — the one reader of graphs/policies/browser-playtest.yaml: the exploratory playtest's bounds
// (allowed origins · recipe steps · actions per run · run time). No literal bound lives in code: a missing or malformed
// value is null (no playtest), never a fallback. Pure (the desktop bundles the YAML).
import policyPack from '../../graphs/policies/browser-playtest.yaml';

export interface PlaytestPolicy {
  readonly origins: readonly string[];
  readonly maxSteps: number;
  readonly maxActions: number;
  readonly maxRunMs: number;
}

const positiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

/** An http(s) origin written exactly as its own origin (no path, query, credentials or trailing slash). */
const isOrigin = (v: unknown): v is string => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin === v;
  } catch { return false; }
};

/** The YAML pack → the policy, or null when any value is missing or malformed (fail closed). */
export function parsePlaytestPolicy(pack: unknown): PlaytestPolicy | null {
  const p = (pack as { playtest?: Record<string, unknown> } | null)?.playtest;
  if (!p || typeof p !== 'object') return null;
  const origins = p.allowed_origins;
  if (!Array.isArray(origins) || !origins.length || !origins.every(isOrigin)) return null;
  if (!positiveInt(p.max_recipe_steps) || !positiveInt(p.max_actions) || !positiveInt(p.max_run_ms)) return null;
  return { origins: [...origins], maxSteps: p.max_recipe_steps, maxActions: p.max_actions, maxRunMs: p.max_run_ms };
}

export function playtestPolicy(): PlaytestPolicy | null { return parsePlaytestPolicy(policyPack); }
