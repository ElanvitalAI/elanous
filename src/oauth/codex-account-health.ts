import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { prodInstanceRoot } from '../instance/resolve.js';
import { loadTokens } from './store.js';

export type CodexSubscriptionPath = 'codex-multi-account-rotation' | 'codex-single-account';
export type CodexDecisionVerdict = 'keep' | 'owner-approval-required' | 'halt';

export interface CodexSubscriptionDecisionInput {
  readonly selectedAccount: string;
  readonly selectionReason: string;
  readonly selectionSource: string;
  readonly rotationEnabled: boolean;
  readonly explicit: boolean;
  readonly knownAccountCount: number;
  readonly accountNames: readonly string[];
  readonly billingPath?: 'subscription-oauth' | 'credits-api';
  readonly unauthorized?: boolean;
  readonly recordedAt?: string;
}

export interface CodexSubscriptionDecisionRecord {
  readonly schema: 'tos-subscription-decision@1';
  readonly provider: 'openai-codex';
  readonly credentialFree: true;
  readonly observed: {
    readonly path: CodexSubscriptionPath;
    readonly liveOperational: boolean;
    readonly billingPath: 'subscription-oauth' | 'credits-api';
    readonly rotationEnabled: boolean;
    readonly explicit: boolean;
    readonly knownAccountCount: number;
    readonly accountNames: readonly string[];
    readonly selectedAccount: string;
    readonly selectionReason: string;
    readonly selectionSource: string;
    readonly unauthorized: boolean;
  };
  readonly policy: {
    readonly rule: string;
    readonly docRef: string;
  };
  readonly decision: {
    readonly verdict: CodexDecisionVerdict;
    readonly requiresOwnerApproval: boolean;
    readonly approver: string | null;
    readonly action: string;
    readonly applied: boolean;
    readonly reason: string;
  };
  readonly recordedAt: string;
}

const SECRET_LABEL_RE = /token|secret|bearer|\bsk-/iu;
const CREDENTIAL_FIELD_RE = /"(?:accessToken|refreshToken|idToken|accountId)"/u;
const SAFE_ACCOUNT_NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/iu;

function healthDir(storePath: string): string {
  return join(dirname(storePath), 'codex-account-health');
}

function recordPath(storePath: string, storeKey: string, credentialFingerprint: string): string {
  const key = createHash('sha256').update(storeKey).digest('hex');
  return join(healthDir(storePath), `${key}-${credentialFingerprint}.json`);
}

function decisionRecordPath(storePath: string): string {
  return join(healthDir(storePath), 'subscription-decision.json');
}

function fingerprint(refreshToken: string): string {
  return createHash('sha256').update(refreshToken).digest('hex');
}

function writeJsonAtomicPrivate(path: string, value: unknown, beforeRename?: () => boolean): boolean {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    if (beforeRename && !beforeRename()) return false;
    renameSync(temporary, path);
    return true;
  } finally {
    if (existsSync(temporary)) rmSync(temporary);
  }
}

function sanitizeAccountName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || SECRET_LABEL_RE.test(trimmed) || !SAFE_ACCOUNT_NAME.test(trimmed)) {
    throw new Error(`unsafe codex account label for decision record: ${trimmed ? 'rejected' : 'empty'}`);
  }
  return trimmed;
}

/** Access-only mirrors have no refresh grant; their access token identifies the rejected snapshot. */
export function codexHealthCredential(tokens: { refreshToken?: string; accessToken?: string }): string {
  return tokens.refreshToken || tokens.accessToken || '';
}

/** A rejected refresh grant stays excluded until a new grant replaces it. No credential bytes are persisted. */
export function recordCodexUnauthorized(storePath: string, storeKey: string, refreshToken: string): boolean {
  if (!refreshToken) return false;
  // A delayed 401 from the former grant must not reject a replacement already in the store.
  const current = loadTokens(storeKey, storePath);
  if (codexHealthCredential(current?.tokens ?? {}) !== refreshToken) return false;
  const fp = fingerprint(refreshToken);
  return writeJsonAtomicPrivate(
    recordPath(storePath, storeKey, fp),
    { fingerprint: fp, at: Date.now() },
    () => codexHealthCredential(loadTokens(storeKey, storePath)?.tokens ?? {}) === refreshToken,
  );
}

export function isCodexUnauthorized(
  storePath: string, storeKey: string, refreshToken: string,
  defaultStorePath = join(prodInstanceRoot(), 'auth.json'),
): boolean {
  if (!refreshToken) return false;
  // The selected credential may live in the default auth root while the caller uses a config root.
  // Fingerprints still bind the rejection to the exact credential, never just the account name.
  for (const candidatePath of new Set([storePath, defaultStorePath])) {
    try {
      const data: unknown = JSON.parse(readFileSync(recordPath(candidatePath, storeKey, fingerprint(refreshToken)), 'utf8'));
      if (!!data && typeof data === 'object' && 'fingerprint' in data
        && data.fingerprint === fingerprint(refreshToken)) return true;
    } catch { /* the next store root may hold the selected credential */ }
  }
  return false;
}

/**
 * Produce a credential-free decision contract record for the live Codex account path,
 * separating observed operational state from owner-approval policy verdicts.
 */
export function buildCodexSubscriptionDecision(input: CodexSubscriptionDecisionInput): CodexSubscriptionDecisionRecord {
  const selectedAccount = sanitizeAccountName(input.selectedAccount);
  const accountNames = [...new Set(input.accountNames.map(sanitizeAccountName))].sort();
  const billingPath = input.billingPath ?? 'subscription-oauth';
  const unauthorized = input.unauthorized === true;
  const multiAccount = input.knownAccountCount > 1 && (input.rotationEnabled || input.selectionSource === 'rotated');
  const path: CodexSubscriptionPath = multiAccount ? 'codex-multi-account-rotation' : 'codex-single-account';
  const liveOperational = !unauthorized && selectedAccount.length > 0;

  let decision: CodexSubscriptionDecisionRecord['decision'];
  if (unauthorized) {
    decision = {
      verdict: 'halt',
      requiresOwnerApproval: true,
      approver: 'CROWN',
      action: 'halt-or-reauth-codex-credential',
      applied: false,
      reason: 'selected Codex credential is unauthorized; halt execution until credential is replaced by owner',
    };
  } else if (multiAccount && billingPath === 'subscription-oauth') {
    decision = {
      verdict: 'owner-approval-required',
      requiresOwnerApproval: true,
      approver: 'CROWN',
      action: 'confirm-keep-or-migrate-to-api-credits',
      applied: false,
      reason: 'multi-account Codex subscription rotation operates live, but token pooling across accounts requires owner approval',
    };
  } else {
    decision = {
      verdict: 'keep',
      requiresOwnerApproval: false,
      approver: null,
      action: 'keep-single-path',
      applied: true,
      reason: billingPath === 'credits-api'
        ? 'API-credits billing path requires no subscription-sharing owner exception'
        : 'single non-pooled Codex subscription account does not share subscription tokens across accounts',
    };
  }

  return {
    schema: 'tos-subscription-decision@1',
    provider: 'openai-codex',
    credentialFree: true,
    observed: {
      path,
      liveOperational,
      billingPath,
      rotationEnabled: input.rotationEnabled,
      explicit: input.explicit,
      knownAccountCount: input.knownAccountCount,
      accountNames,
      selectedAccount,
      selectionReason: input.selectionReason,
      selectionSource: input.selectionSource,
      unauthorized,
    },
    policy: {
      rule: 'OpenAI Terms forbid sharing or pooling consumer subscription tokens across accounts or users',
      docRef: 'https://openai.com/policies/terms-of-use',
    },
    decision,
    recordedAt: input.recordedAt ?? new Date().toISOString(),
  };
}

/** Persist a credential-free subscription-path decision record beside codex-account-health state. */
export function recordCodexSubscriptionDecision(storePath: string, record: CodexSubscriptionDecisionRecord): string {
  const serialized = JSON.stringify(record);
  if (CREDENTIAL_FIELD_RE.test(serialized) || SECRET_LABEL_RE.test(record.observed.selectedAccount)) {
    throw new Error('refused to persist credential material in subscription decision record');
  }
  const path = decisionRecordPath(storePath);
  writeJsonAtomicPrivate(path, record);
  return path;
}

/** Read a persisted subscription-path decision record if present. */
export function readCodexSubscriptionDecision(storePath: string): CodexSubscriptionDecisionRecord | null {
  try {
    return JSON.parse(readFileSync(decisionRecordPath(storePath), 'utf8')) as CodexSubscriptionDecisionRecord;
  } catch {
    return null;
  }
}
