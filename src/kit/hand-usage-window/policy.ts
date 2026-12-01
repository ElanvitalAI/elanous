// HAND-USAGE-WINDOW policy loader (graphs/policies/hand-usage-window.yaml).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export type UsageWindowName = 'five_hour' | 'weekly';

export interface HandUsageWindowPolicy {
  readonly version: 1;
  readonly windows: readonly UsageWindowName[];
  readonly exhaustedUtilization: number;
  readonly neverOverage: boolean;
  readonly preferEarliestReset: boolean;
  readonly maxResumeWaitHours: number;
}

const VALID_WINDOWS: ReadonlySet<string> = new Set(['five_hour', 'weekly']);

export function handUsageWindowPolicyPath(root = resolve(import.meta.dir, '../../..')): string {
  return join(root, 'graphs', 'policies', 'hand-usage-window.yaml');
}

export function parseHandUsageWindowPolicy(raw: unknown): HandUsageWindowPolicy {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('hand-usage-window policy: expected mapping');
  }
  const doc = raw as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('hand-usage-window policy: version must be 1');
  if (!Array.isArray(doc.windows) || doc.windows.length === 0) {
    throw new Error('hand-usage-window policy: windows must be non-empty list');
  }
  const windows: UsageWindowName[] = [];
  for (const w of doc.windows) {
    if (typeof w !== 'string' || !VALID_WINDOWS.has(w)) {
      throw new Error(`hand-usage-window policy: invalid window ${String(w)}`);
    }
    if (!windows.includes(w as UsageWindowName)) {
      windows.push(w as UsageWindowName);
    }
  }
  const exhaustedUtilization = doc.exhausted_utilization;
  if (typeof exhaustedUtilization !== 'number' || !Number.isFinite(exhaustedUtilization) || exhaustedUtilization <= 0 || exhaustedUtilization > 1) {
    throw new Error('hand-usage-window policy: exhausted_utilization must be in (0, 1]');
  }
  if (typeof doc.never_overage !== 'boolean') {
    throw new Error('hand-usage-window policy: never_overage must be boolean');
  }
  if (typeof doc.prefer_earliest_reset !== 'boolean') {
    throw new Error('hand-usage-window policy: prefer_earliest_reset must be boolean');
  }
  const maxResumeWaitHours = doc.max_resume_wait_hours;
  if (typeof maxResumeWaitHours !== 'number' || !Number.isFinite(maxResumeWaitHours) || maxResumeWaitHours <= 0) {
    throw new Error('hand-usage-window policy: max_resume_wait_hours must be > 0');
  }
  return {
    version: 1,
    windows,
    exhaustedUtilization,
    neverOverage: doc.never_overage,
    preferEarliestReset: doc.prefer_earliest_reset,
    maxResumeWaitHours,
  };
}

export function loadHandUsageWindowPolicy(filePath = handUsageWindowPolicyPath()): HandUsageWindowPolicy {
  return parseHandUsageWindowPolicy(parseYaml(readFileSync(filePath, 'utf8')));
}
