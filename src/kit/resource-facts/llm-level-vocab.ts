// DESKTOP-MAIN-BUNDLE-BUN-IMPORT — leaf vocabulary split out of llm-accounts.ts (re-exported there, behaviour unchanged) so that
// resource-ledger.ts → llm-policy-events.ts no longer drags the llm pack/roles/decide/incident/gate-desk/land-graph chain into
// the desktop main bundle (target node) that loads the browser session actor.

export const LEVELS = ['L0', 'L1', 'L2', 'L3'] as const;
export type Level = typeof LEVELS[number];
export const levelRank = (l: Level): number => LEVELS.indexOf(l);

/** Closed action vocabulary of levels, phases and overrides. */
export const PLAIN_ACTIONS = ['demote', 'skip', 'tier_down', 'credits_deny', 'credits_allow'] as const;
export type PlainAction = typeof PLAIN_ACTIONS[number];
export type LevelAction = PlainAction | `fallback:${number}` | `mode:${string}`;
export function isLevelAction(v: unknown, phases?: readonly string[]): v is LevelAction {
  if (typeof v !== 'string') return false;
  if ((PLAIN_ACTIONS as readonly string[]).includes(v)) return true;
  if (/^fallback:\d+$/u.test(v)) return true;
  const m = /^mode:([a-z0-9-]+)$/u.exec(v);
  return !!m && (!phases || phases.includes(m[1]!) || m[1] === 'normal');
}

// FUEL-BUDGET-ENFORCE: `:credits:pace` = the account's hourly spend-trend resource (the 연료관 writes its level).
const RESOURCE_RE = /^[a-z0-9][a-z0-9._-]*:[a-z0-9][a-z0-9._-]*(?::credits(?::pace)?)?$/u;
export const isResourceId = (v: unknown): v is string => typeof v === 'string' && RESOURCE_RE.test(v);
