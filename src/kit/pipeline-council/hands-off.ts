// HANDS-OFF-NO-CLAUDE-DAY — the shipped, self-counting 24-hour verifier.
// The event rows are supplied by the fleet/SCM boundary; every decision below is computed here rather than
// trusting a pre-computed rate or share from that boundary.

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface HandsOffPullRequest {
  readonly mergedAt: string;
  readonly mergedBy: string;
}

export interface HandsOffHour {
  readonly at: string;
  readonly pullRequests: readonly HandsOffPullRequest[];
}

export interface HandsOffOwnerResponse {
  readonly shortfallAt: string;
  readonly cause: string;
  readonly action: string;
  readonly actedAt: string;
}

export interface HandsOffEvidence {
  /** The 24 completed one-hour buckets, oldest first. */
  readonly hours: readonly HandsOffHour[];
  /** Commands observed by the fleet boundary during the same 24 hours. An empty list is the observed no-command result. */
  readonly commands: readonly { readonly at: string; readonly command: string }[];
  /** The flow owner's response ledger, including cause and action timestamps. */
  readonly ownerResponses: readonly HandsOffOwnerResponse[];
}

export interface HandsOffReport {
  readonly hours: number;
  /** Hourly counts in the window beginning at the first observed bucket; null means not measured. */
  readonly hourlyLandings: readonly { readonly at: string; readonly landed: number | null }[];
  readonly minimumLandedPerHour: number;
  readonly merged: number;
  readonly systemMerged: number;
  readonly systemShare: number;
  readonly claudeCommands: number;
  readonly shortfalls: readonly { readonly at: string; readonly landed: number }[];
  readonly responseFailures: readonly string[];
  /** Explicitly identifies the calculation as the verifier's count, not an input field. */
  readonly countedBy: 'hands-off-verifier';
}

export interface HandsOffVerification {
  readonly ok: boolean;
  readonly expected: string;
  readonly observed: string;
  readonly report: HandsOffReport;
}

export interface HandsOffPolicy {
  readonly minHours: number;
  readonly minLandedPerHour: number;
  readonly minSystemShare: number;
  readonly responseLimitMs: number;
}

const CLAUDE = /(?:^|\s|\/)(?:claude(?:\.exe)?|claude-code)(?:\s|$)/iu;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

export const handsOffPolicyPath = (root = resolve(import.meta.dir, '../../..')): string =>
  join(root, 'graphs', 'policies', 'hands-off-no-claude-day.yaml');

const positiveNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new Error(`hands-off policy: ${key} must be a positive number`);
  }
  return v;
};

/** Parse + validate graphs/policies/hands-off-no-claude-day.yaml (pure). Throws on missing or malformed values. */
export function parseHandsOffPolicy(text: string): HandsOffPolicy {
  const doc = (parse(text) ?? {}) as Record<string, unknown>;
  if (doc.version !== 1) throw new Error('hands-off policy: version must be 1');
  const minHours = positiveNum(doc.min_hours, 'min_hours');
  const minLandedPerHour = positiveNum(doc.min_landed_per_hour, 'min_landed_per_hour');
  const minSystemShare = positiveNum(doc.min_system_share, 'min_system_share');
  if (minSystemShare > 1) throw new Error('hands-off policy: min_system_share must be <= 1');
  const responseLimitMin = positiveNum(doc.response_limit_min, 'response_limit_min');
  return {
    minHours,
    minLandedPerHour,
    minSystemShare,
    responseLimitMs: responseLimitMin * MINUTE_MS,
  };
}

export function loadHandsOffPolicy(path = handsOffPolicyPath()): HandsOffPolicy {
  if (!existsSync(path)) throw new Error(`hands-off policy missing: ${path}`);
  return parseHandsOffPolicy(readFileSync(path, 'utf8'));
}

/**
 * Verify the HANDS-OFF-NO-CLAUDE-DAY contract from raw fleet observations.
 *
 * This deliberately does not accept `landsPerHour`, `systemShare`, or a caller-supplied shortfall list:
 * those are precisely the values the promise says the report must count itself.
 */
export function verifyHandsOffNoClaudeDay(
  evidence: HandsOffEvidence,
  policy: HandsOffPolicy = loadHandsOffPolicy(),
): HandsOffVerification {
  const hours = [...(evidence.hours ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const landed = hours.map(hour => ({ at: hour.at, landed: hour.pullRequests.length }));
  const merged = hours.reduce((sum, hour) => sum + hour.pullRequests.length, 0);
  const systemMerged = hours.reduce((sum, hour) => sum + hour.pullRequests.filter(pr => pr.mergedBy === 'system').length, 0);
  const systemShare = merged === 0 ? 0 : systemMerged / merged;
  const commands = evidence.commands ?? [];
  const claudeCommands = commands.filter(command => CLAUDE.test(command.command)).length;
  const shortfalls = landed.filter(hour => hour.landed < policy.minLandedPerHour);
  const responses = evidence.ownerResponses ?? [];
  const responseFailures: string[] = [];
  for (const shortfall of shortfalls) {
    const candidates = responses.filter(response => response.shortfallAt === shortfall.at);
    const response = candidates.sort((a, b) => Date.parse(a.actedAt) - Date.parse(b.actedAt))[0];
    if (!response) {
      responseFailures.push(`${shortfall.at}: no owner response`);
      continue;
    }
    const elapsed = Date.parse(response.actedAt) - Date.parse(shortfall.at);
    if (!response.cause.trim() || !response.action.trim()) responseFailures.push(`${shortfall.at}: owner response must name cause and action`);
    else if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed > policy.responseLimitMs)
      responseFailures.push(`${shortfall.at}: owner acted after ${Number.isFinite(elapsed) ? Math.round(elapsed / MINUTE_MS) : 'unknown'} minutes`);
  }
  const enoughHours = hours.length === policy.minHours;
  const contiguousHours = enoughHours && hours.every((hour, index) => index === 0 || Date.parse(hour.at) - Date.parse(hours[index - 1]!.at) === HOUR_MS);
  const ok = enoughHours && contiguousHours && shortfalls.length === 0 && claudeCommands === 0 && systemShare >= policy.minSystemShare && responseFailures.length === 0;
  const report: HandsOffReport = {
    hours: hours.length,
    hourlyLandings: (() => {
      const start = Date.parse(hours[0]?.at ?? '');
      if (!Number.isFinite(start)) return landed;
      const rows = new Map(landed.map(row => [Date.parse(row.at), row.landed]));
      const end = Math.max(start + (policy.minHours - 1) * HOUR_MS, ...landed.map(row => Date.parse(row.at)).filter(Number.isFinite));
      // Limit malformed or unexpectedly distant evidence from allocating an unbounded report.
      const count = Math.min(Math.floor((end - start) / HOUR_MS) + 1, Math.max(policy.minHours, hours.length));
      return Array.from({ length: count }, (_, i) => {
        const at = start + i * HOUR_MS;
        return { at: new Date(at).toISOString(), landed: rows.get(at) ?? null };
      });
    })(),
    minimumLandedPerHour: landed.length ? Math.min(...landed.map(row => row.landed)) : 0,
    merged,
    systemMerged,
    systemShare,
    claudeCommands,
    shortfalls,
    responseFailures,
    countedBy: 'hands-off-verifier',
  };
  const responseLimitMin = Math.round(policy.responseLimitMs / MINUTE_MS);
  const expected = `${policy.minHours} contiguous hours with at least ${policy.minLandedPerHour} landed pull requests each hour, no Claude command, system merge share ≥ ${Math.round(policy.minSystemShare * 100)}%, and every shortfall answered with cause + action within ${responseLimitMin} minutes`;
  const observed = `${hours.length} hours; minimum landed/hour=${report.minimumLandedPerHour}; merged=${merged}; systemMerged=${systemMerged}; systemShare=${(systemShare * 100).toFixed(2)}%; Claude commands=${claudeCommands}; shortfalls=${shortfalls.length}; response failures=${responseFailures.length}`;
  return { ok, expected, observed, report };
}
