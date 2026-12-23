// LAUNCH-ENV: a mission host has no copy of the HQ ledger, so whoever starts a body there sends the HQ values with the launch. Every
// value that travels is in this one list. A launch by hand gets it from `eln mission launch-env`.
import { workLimits, workLimitsEnv } from '../worker/work-limits.js';
import { pushScopeEnv } from './push-scope.js';

export const launchEnv = (stateRoot?: string): Record<string, string> =>
  ({ ...workLimitsEnv(workLimits(process.env, stateRoot)), ...pushScopeEnv(stateRoot) });
