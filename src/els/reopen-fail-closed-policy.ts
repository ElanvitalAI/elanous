/**
 * FU-39389-REOPEN-FAIL-CLOSED policy & retry verification helper.
 *
 * Enforces UX #116997 fail-closed criteria before an uncertain tab creation
 * can be retried via `r -> Enter`:
 *   1. A fresh `ls` listing must succeed before retry is admitted.
 *   2. The target workspace must still exist and not be in concurrent retry contention.
 *   3. If a new pane matching the uncertain creation already appeared in `ls`, return `already-exists`
 *      so the prompt closes cleanly without issuing a duplicate `new`.
 *   4. Any list failure or workspace contention keeps the prompt in unknown-guarded state.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import type { ElsResult } from './core.js';

export type RetryVerificationVerdict =
  | 'allow'
  | 'list-unavailable'
  | 'workspace-conflict'
  | 'already-exists';

export interface ElsReopenFailClosedPolicy {
  readonly schemaVersion: number;
  readonly policyId: string;
  readonly requireListingBeforeRetry: boolean;
  readonly rejectConcurrentWorkspaceContention: boolean;
  readonly preserveUnknownOnFailedList: boolean;
}

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_POLICY_PATH = resolve(THIS_DIR, '../../graphs/policies/els-reopen-fail-closed.yaml');

const DEFAULT_FALLBACK_POLICY: ElsReopenFailClosedPolicy = {
  schemaVersion: 1,
  policyId: 'els-reopen-fail-closed',
  requireListingBeforeRetry: true,
  rejectConcurrentWorkspaceContention: true,
  preserveUnknownOnFailedList: true,
};

let cachedDefaultPolicy: ElsReopenFailClosedPolicy | null = null;

function assertBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`ELS_REOPEN_POLICY_INVALID:${label}`);
  return value;
}

export function loadElsReopenFailClosedPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): ElsReopenFailClosedPolicy {
  const isDefault = policyPath === DEFAULT_POLICY_PATH;
  if (isDefault && cachedDefaultPolicy) return cachedDefaultPolicy;
  if (!existsSync(policyPath)) {
    if (isDefault) {
      cachedDefaultPolicy = DEFAULT_FALLBACK_POLICY;
      return DEFAULT_FALLBACK_POLICY;
    }
    throw new Error(`ELS_REOPEN_POLICY_MISSING:${policyPath}`);
  }
  const parsed: unknown = parseYaml(readFileSync(policyPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ELS_REOPEN_POLICY_INVALID:root');
  }
  const raw = parsed as Record<string, unknown>;
  if (typeof raw.schemaVersion !== 'number' || !Number.isSafeInteger(raw.schemaVersion) || Math.sign(raw.schemaVersion) !== 1) {
    throw new Error('ELS_REOPEN_POLICY_INVALID:schemaVersion');
  }
  if (typeof raw.policyId !== 'string' || raw.policyId.trim().length === 0) {
    throw new Error('ELS_REOPEN_POLICY_INVALID:policyId');
  }
  const loaded: ElsReopenFailClosedPolicy = {
    schemaVersion: raw.schemaVersion,
    policyId: raw.policyId.trim(),
    requireListingBeforeRetry: assertBoolean(raw.requireListingBeforeRetry, 'requireListingBeforeRetry'),
    rejectConcurrentWorkspaceContention: assertBoolean(raw.rejectConcurrentWorkspaceContention, 'rejectConcurrentWorkspaceContention'),
    preserveUnknownOnFailedList: assertBoolean(raw.preserveUnknownOnFailedList, 'preserveUnknownOnFailedList'),
  };
  if (isDefault) cachedDefaultPolicy = loaded;
  return loaded;
}

/**
 * Evaluate a fresh `ls` result before admitting an `r -> Enter` retry for an uncertain tab creation.
 */
export function verifyWorkspaceListingForRetry(input: {
  readonly lsResult: ElsResult | null;
  readonly targetWorkspace: string | undefined;
  readonly inFlightWorkspaces?: ReadonlySet<string>;
  readonly priorPaneIds?: ReadonlySet<string>;
  readonly expectedTitle?: string;
  readonly policy?: ElsReopenFailClosedPolicy;
}): RetryVerificationVerdict {
  const policy = input.policy ?? loadElsReopenFailClosedPolicy();
  if (
    policy.rejectConcurrentWorkspaceContention
    && input.targetWorkspace
    && input.inFlightWorkspaces?.has(input.targetWorkspace)
  ) {
    return 'workspace-conflict';
  }
  if (!policy.requireListingBeforeRetry) return 'allow';
  if (!input.lsResult || input.lsResult.exitCode !== 0) {
    return policy.preserveUnknownOnFailedList ? 'list-unavailable' : 'allow';
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(input.lsResult.message);
  } catch {
    return policy.preserveUnknownOnFailedList ? 'list-unavailable' : 'allow';
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return policy.preserveUnknownOnFailedList ? 'list-unavailable' : 'allow';
  }
  const body = parsed as {
    panes?: Array<{ pane?: string; title?: string; ws?: string; wsId?: string; workspace?: string; workspaceId?: string }>;
    workspaces?: Array<{ id?: string; name?: string }>;
  };
  if (!Array.isArray(body.panes)) {
    return policy.preserveUnknownOnFailedList ? 'list-unavailable' : 'allow';
  }
  const matchesWorkspace = (
    p: { ws?: string; wsId?: string; workspace?: string; workspaceId?: string },
    wsRef: string,
  ): boolean => p.ws === wsRef || p.wsId === wsRef || p.workspace === wsRef || p.workspaceId === wsRef;

  if (input.targetWorkspace && policy.rejectConcurrentWorkspaceContention) {
    const wsRef = input.targetWorkspace;
    const inWorkspaces = Array.isArray(body.workspaces)
      && body.workspaces.some((w) => w.id === wsRef || w.name === wsRef);
    const inPanes = body.panes.some((p) => matchesWorkspace(p, wsRef));
    if (!inWorkspaces && !inPanes) {
      return 'workspace-conflict';
    }
  }
  if (input.priorPaneIds && input.expectedTitle !== undefined) {
    const wantedTitle = input.expectedTitle.trim();
    const appeared = body.panes.some((p) => {
      if (!p.pane || input.priorPaneIds!.has(p.pane)) return false;
      if (input.targetWorkspace && !matchesWorkspace(p, input.targetWorkspace)) return false;
      if (!wantedTitle) return true;
      return typeof p.title === 'string' && p.title.trim() === wantedTitle;
    });
    if (appeared) return 'already-exists';
  }
  return 'allow';
}
