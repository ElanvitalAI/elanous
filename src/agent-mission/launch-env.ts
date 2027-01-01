// LAUNCH-ENV: a mission host has no copy of the HQ ledger, so whoever starts a body there sends the HQ values with the launch. Every
// value that travels is in this one list. A launch by hand gets it from `eln mission launch-env`.
import { WORK_LIMIT_KEYS, workLimits, workLimitsEnv } from '../worker/work-limits.js';
import { pushScopeEnv } from './push-scope.js';

/** Registry keys actually carried by the launch environment. */
export const LAUNCH_VALUE_KEYS: readonly string[] = [
  ...WORK_LIMIT_KEYS.map(key => `work-limits.yaml#${key}`),
  'mission-push-scope.yaml#enabled',
  'fleet-conductor.yaml#foreign_pr.file_cap',
  'fleet-conductor.yaml#foreign_pr.extra_files',
];

export const launchEnv = (stateRoot?: string): Record<string, string> =>
  ({ ...workLimitsEnv(workLimits(process.env, stateRoot), stateRoot), ...pushScopeEnv(stateRoot) });
