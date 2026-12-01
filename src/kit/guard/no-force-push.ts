// GIT-NO-FORCE-PUSH-GUARD (0.4.12 P1):
// Rejects `--force`, `--force-with-lease`, `--force-if-includes`, `-f`, forced `+refspec`,
// and non-fast-forward updates on seat worktree pushes, guiding operators to `git merge origin/main`
// and recording blocked/bypassed incidents to a durable JSONL ledger.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface NoForcePushPolicy {
  readonly schema: number;
  readonly policyId: string;
  readonly cellId: string;
  readonly forbiddenPushFlags: readonly string[];
  readonly forbidForcedRefspecPrefix: boolean;
  readonly forbidNonFastForwardPush: boolean;
  readonly guidanceCommand: string;
  readonly recordIncidents: boolean;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/git-no-force-push-guard.yaml',
);

export const GIT_ZERO_SHA = '0'.repeat(40);

export function loadNoForcePushPolicy(policyPath = DEFAULT_POLICY_PATH): NoForcePushPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Partial<NoForcePushPolicy> | null;
  if (!raw || typeof raw !== 'object') {
    throw new Error(`git-no-force-push-guard policy invalid at ${policyPath}`);
  }
  return {
    schema: typeof raw.schema === 'number' ? raw.schema : 1,
    policyId: typeof raw.policyId === 'string' ? raw.policyId : 'git-no-force-push-guard',
    cellId: typeof raw.cellId === 'string' ? raw.cellId : 'GIT-NO-FORCE-PUSH-GUARD',
    forbiddenPushFlags:
      Array.isArray(raw.forbiddenPushFlags) && raw.forbiddenPushFlags.length > 0
        ? (raw.forbiddenPushFlags as string[])
        : ['-f', '--force', '--force-with-lease', '--force-if-includes'],
    forbidForcedRefspecPrefix: raw.forbidForcedRefspecPrefix !== false,
    forbidNonFastForwardPush: raw.forbidNonFastForwardPush !== false,
    guidanceCommand:
      typeof raw.guidanceCommand === 'string' && raw.guidanceCommand.trim()
        ? raw.guidanceCommand.trim()
        : 'git merge origin/main',
    recordIncidents: raw.recordIncidents !== false,
  };
}

export type ForcePushBlockCode =
  | 'force_flag_forbidden'
  | 'forced_refspec_forbidden'
  | 'non_fast_forward_push';

export interface GitPushGuardDecision {
  readonly allowed: boolean;
  readonly isPushCommand: boolean;
  readonly code?: ForcePushBlockCode;
  readonly matchedToken?: string;
  readonly guidance?: string;
  readonly message?: string;
}

export interface PrePushRefUpdate {
  readonly localRef: string;
  readonly localSha: string;
  readonly remoteRef: string;
  readonly remoteSha: string;
}

export interface PrePushGuardDecision {
  readonly allowed: boolean;
  readonly blockedUpdates: readonly {
    readonly update: PrePushRefUpdate;
    readonly code: ForcePushBlockCode;
    readonly message: string;
  }[];
  readonly guidance?: string;
}

export interface ForcePushIncidentEntry {
  readonly schema: number;
  readonly timestampMs: number;
  readonly policyId: string;
  readonly seatId: string;
  readonly branch: string;
  readonly code: ForcePushBlockCode;
  readonly matchedToken: string;
  readonly bypassed: boolean;
  readonly guidance: string;
  readonly detail: string;
}

/**
 * Find the index of the git subcommand (skipping `git` binary token and global options like `-C <dir>`, `-c k=v`).
 */
function findGitSubcommandIndex(argv: readonly string[]): number {
  let i = 0;
  if (argv[0] === 'git' || argv[0]?.endsWith('/git')) i = 1;
  const globalWithArg = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
  while (i < argv.length) {
    const tok = argv[i]!;
    if (tok === '--') return -1;
    if (globalWithArg.has(tok)) {
      i += 2;
      continue;
    }
    if (tok.startsWith('-')) {
      i += 1;
      continue;
    }
    return i;
  }
  return -1;
}

function isCombinedShortForceFlag(tok: string): boolean {
  if (!tok.startsWith('-') || tok.startsWith('--')) return false;
  const body = tok.slice(1);
  if (!body || body.length === 1) return false;
  return body.includes('f');
}

/**
 * Evaluate a git command argv (e.g. from `bin/elanous.mjs git ...`) and refuse any force-push
 * flags or `+refspec` updates with explicit `git merge origin/main` guidance.
 */
export function evaluateGitPushCommand(
  argv: readonly string[],
  opts?: {
    readonly policy?: NoForcePushPolicy;
    readonly ledgerPath?: string;
    readonly seatId?: string;
    readonly branch?: string;
    readonly nowMs?: number;
  },
): GitPushGuardDecision {
  const policy = opts?.policy ?? loadNoForcePushPolicy();
  const subIdx = findGitSubcommandIndex(argv);
  if (subIdx < 0 || argv[subIdx] !== 'push') {
    return { allowed: true, isPushCommand: false };
  }

  const pushArgs = argv.slice(subIdx + 1);
  const exactForbidden = new Set(policy.forbiddenPushFlags);
  let pastDoubleDash = false;
  let positionalCount = 0;

  for (const tok of pushArgs) {
    if (!pastDoubleDash && tok === '--') {
      pastDoubleDash = true;
      continue;
    }
    if (!pastDoubleDash && tok.startsWith('-')) {
      const flagName = tok.includes('=') ? tok.slice(0, tok.indexOf('=')) : tok;
      if (exactForbidden.has(flagName) || isCombinedShortForceFlag(tok)) {
        const message = `force push forbidden (${tok}); rebase/force-push is disabled in seat worktrees — use '${policy.guidanceCommand}' instead`;
        if (policy.recordIncidents && opts?.ledgerPath) {
          recordForcePushIncident(opts.ledgerPath, {
            schema: policy.schema,
            timestampMs: opts.nowMs ?? Date.now(),
            policyId: policy.policyId,
            seatId: opts.seatId ?? 'unknown',
            branch: opts.branch ?? 'unknown',
            code: 'force_flag_forbidden',
            matchedToken: tok,
            bypassed: false,
            guidance: policy.guidanceCommand,
            detail: message,
          });
        }
        return {
          allowed: false,
          isPushCommand: true,
          code: 'force_flag_forbidden',
          matchedToken: tok,
          guidance: policy.guidanceCommand,
          message,
        };
      }
      continue;
    }

    positionalCount += 1;
    // Positional #1 is remote (e.g. origin); subsequent positionals are refspecs where leading `+` forces non-ff update.
    if (
      policy.forbidForcedRefspecPrefix &&
      positionalCount !== 1 &&
      tok.startsWith('+')
    ) {
      const message = `forced refspec '${tok}' forbidden in seat worktrees — use '${policy.guidanceCommand}' instead`;
      if (policy.recordIncidents && opts?.ledgerPath) {
        recordForcePushIncident(opts.ledgerPath, {
          schema: policy.schema,
          timestampMs: opts.nowMs ?? Date.now(),
          policyId: policy.policyId,
          seatId: opts.seatId ?? 'unknown',
          branch: opts.branch ?? 'unknown',
          code: 'forced_refspec_forbidden',
          matchedToken: tok,
          bypassed: false,
          guidance: policy.guidanceCommand,
          detail: message,
        });
      }
      return {
        allowed: false,
        isPushCommand: true,
        code: 'forced_refspec_forbidden',
        matchedToken: tok,
        guidance: policy.guidanceCommand,
        message,
      };
    }
  }

  return { allowed: true, isPushCommand: true };
}

/**
 * Parse git `pre-push` hook stdin lines (`<localRef> <localSha> <remoteRef> <remoteSha>`).
 */
export function parsePrePushStdin(stdinText: string): readonly PrePushRefUpdate[] {
  const updates: PrePushRefUpdate[] = [];
  for (const rawLine of stdinText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [localRef, localSha, remoteRef, remoteSha] = line.split(/\s+/);
    if (!localRef || !localSha || !remoteRef || !remoteSha) continue;
    updates.push({
      localRef,
      localSha,
      remoteRef,
      remoteSha,
    });
  }
  return updates;
}

/**
 * Evaluate `pre-push` ref updates to reject any non-fast-forward update fail-closed.
 */
export function evaluatePrePushRefUpdates(
  updates: readonly PrePushRefUpdate[],
  isAncestor: (ancestorSha: string, descendantSha: string) => boolean,
  opts?: {
    readonly policy?: NoForcePushPolicy;
    readonly ledgerPath?: string;
    readonly seatId?: string;
    readonly nowMs?: number;
  },
): PrePushGuardDecision {
  const policy = opts?.policy ?? loadNoForcePushPolicy();
  if (!policy.forbidNonFastForwardPush) {
    return { allowed: true, blockedUpdates: [] };
  }

  const blockedUpdates: Array<{
    readonly update: PrePushRefUpdate;
    readonly code: ForcePushBlockCode;
    readonly message: string;
  }> = [];

  for (const update of updates) {
    // New remote branch or branch delete is not a history rewrite of an existing commit.
    if (update.remoteSha === GIT_ZERO_SHA || update.localSha === GIT_ZERO_SHA) {
      continue;
    }
    if (update.remoteSha === update.localSha) {
      continue;
    }
    const fastForward = isAncestor(update.remoteSha, update.localSha);
    if (!fastForward) {
      const message = `non-fast-forward update rejected for ${update.remoteRef} (${update.remoteSha.slice(0, 12)} -> ${update.localSha.slice(0, 12)}); use '${policy.guidanceCommand}' instead of rebase/force-push`;
      blockedUpdates.push({ update, code: 'non_fast_forward_push', message });
      if (policy.recordIncidents && opts?.ledgerPath) {
        recordForcePushIncident(opts.ledgerPath, {
          schema: policy.schema,
          timestampMs: opts.nowMs ?? Date.now(),
          policyId: policy.policyId,
          seatId: opts.seatId ?? 'unknown',
          branch: update.remoteRef,
          code: 'non_fast_forward_push',
          matchedToken: `${update.remoteSha.slice(0, 12)}..${update.localSha.slice(0, 12)}`,
          bypassed: false,
          guidance: policy.guidanceCommand,
          detail: message,
        });
      }
    }
  }

  if (blockedUpdates.length > 0) {
    return {
      allowed: false,
      blockedUpdates,
      guidance: policy.guidanceCommand,
    };
  }
  return { allowed: true, blockedUpdates: [] };
}

export function recordForcePushIncident(
  ledgerPath: string,
  entry: ForcePushIncidentEntry,
): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, JSON.stringify(entry) + '\n', 'utf8');
}

export function readForcePushIncidents(ledgerPath: string): readonly ForcePushIncidentEntry[] {
  if (!existsSync(ledgerPath)) return [];
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ForcePushIncidentEntry);
}
