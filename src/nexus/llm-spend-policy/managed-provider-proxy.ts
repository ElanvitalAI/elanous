// CREDIT-MANAGED-PROVIDER-KEYS (0.4.16):
// Friction-zero Nexus managed provider proxy + SQLite credit deduction ledger:
// - Elanous holds managed provider keys inside its vault; users call without configuring keys.
// - BYOK precedence: when the calling member has their own key, BYOK is used first with zero credit deduction.
// - Managed proxy measures usage and atomically deducts credit units in SQLite ledger (zero hardcoded prices).
// - Zero balance -> degrades cleanly to keyless mode with a top-up card (never leaks managed keys to client).
// - Per-member quota cap & upstream provider failure handling (zero credit charged on failed upstream calls).

import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';

export interface ProviderUsageMetrics {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface UpstreamProviderCallResult {
  readonly ok: boolean;
  readonly outputText?: string;
  readonly usage?: ProviderUsageMetrics;
  readonly errorCode?: string;
}

export interface ManagedProxyRequest {
  readonly memberId: string;
  readonly provider: string;
  readonly prompt: string;
  readonly maxCreditUnitsPerCall?: number;
  readonly nowIso: string;
}

export interface TopUpCard {
  readonly kind: 'credit-top-up-card';
  readonly reason: 'zero-balance' | 'insufficient-balance' | 'call-limit-exceeded';
  readonly memberId: string;
  readonly remainingUnits: number;
  readonly message: string;
}

export interface CreditLedgerRow {
  readonly entryId: string;
  readonly memberId: string;
  readonly provider: string;
  readonly kind: 'grant' | 'deduct';
  readonly deltaUnits: number;
  readonly balanceAfter: number;
  readonly keySource: 'managed-vault' | 'system-grant';
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly createdAt: string;
}

export type ManagedProxyOutcome =
  | {
      readonly ok: true;
      readonly mode: 'byok' | 'managed-credit';
      readonly outputText: string;
      readonly creditsCharged: number;
      readonly remainingUnits: number;
      readonly ledgerEntryId: string | null;
    }
  | {
      readonly ok: false;
      readonly mode: 'keyless-degraded' | 'provider-error';
      readonly reason:
        | 'zero-balance'
        | 'insufficient-balance'
        | 'call-limit-exceeded'
        | 'managed-key-unavailable'
        | 'upstream-provider-failed';
      readonly creditsCharged: 0;
      readonly remainingUnits: number;
      readonly topUpCard?: TopUpCard;
      readonly errorCode?: string;
    };

export interface ManagedProviderProxyDeps {
  readonly db: Database;
  readonly resolveMemberByokKey: (memberId: string, provider: string) => string | undefined;
  readonly resolveManagedVaultKey: (provider: string) => string | undefined;
  /** Caller-supplied unit converter (zero price defaults hardcoded in code prior to pricing approval). */
  readonly meterCreditUnits: (provider: string, usage: ProviderUsageMetrics) => number;
  readonly estimateMinimumUnits: (provider: string) => number;
  readonly invokeUpstream: (input: {
    readonly provider: string;
    readonly apiKey: string;
    readonly prompt: string;
  }) => Promise<UpstreamProviderCallResult> | UpstreamProviderCallResult;
}

export function ensureCreditLedgerSchema(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS member_credit_accounts (
      member_id TEXT PRIMARY KEY,
      balance_units INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_credit_ledger (
      entry_id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      kind TEXT NOT NULL,
      delta_units INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      key_source TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);
}

export function getMemberCreditBalance(db: Database, memberId: string): number {
  ensureCreditLedgerSchema(db);
  const row = db
    .prepare('SELECT balance_units FROM member_credit_accounts WHERE member_id = ?')
    .get(memberId) as { balance_units: number } | null;
  return row ? row.balance_units : 0;
}

export function grantMemberCredits(opts: {
  readonly db: Database;
  readonly memberId: string;
  readonly units: number;
  readonly nowIso: string;
}): CreditLedgerRow {
  if (!Number.isInteger(opts.units) || opts.units <= 0) {
    throw new Error('grant units must be a positive integer');
  }
  ensureCreditLedgerSchema(opts.db);
  const current = getMemberCreditBalance(opts.db, opts.memberId);
  const nextBalance = current + opts.units;
  const entryId = `crd-${randomUUID().slice(0, 12)}`;

  opts.db
    .prepare(
      `INSERT INTO member_credit_accounts (member_id, balance_units, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(member_id) DO UPDATE SET balance_units = excluded.balance_units, updated_at = excluded.updated_at`,
    )
    .run(opts.memberId, nextBalance, opts.nowIso);

  opts.db
    .prepare(
      `INSERT INTO member_credit_ledger
       (entry_id, member_id, provider, kind, delta_units, balance_after, key_source, input_tokens, output_tokens, created_at)
       VALUES (?, ?, 'credit-grant', 'grant', ?, ?, 'system-grant', 0, 0, ?)`,
    )
    .run(entryId, opts.memberId, opts.units, nextBalance, opts.nowIso);

  return {
    entryId,
    memberId: opts.memberId,
    provider: 'credit-grant',
    kind: 'grant',
    deltaUnits: opts.units,
    balanceAfter: nextBalance,
    keySource: 'system-grant',
    inputTokens: 0,
    outputTokens: 0,
    createdAt: opts.nowIso,
  };
}

export function readMemberCreditLedger(db: Database, memberId: string): CreditLedgerRow[] {
  ensureCreditLedgerSchema(db);
  const rows = db
    .prepare(
      `SELECT entry_id, member_id, provider, kind, delta_units, balance_after, key_source, input_tokens, output_tokens, created_at
       FROM member_credit_ledger WHERE member_id = ? ORDER BY rowid ASC`,
    )
    .all(memberId) as Array<{
    entry_id: string;
    member_id: string;
    provider: string;
    kind: 'grant' | 'deduct';
    delta_units: number;
    balance_after: number;
    key_source: 'managed-vault' | 'system-grant';
    input_tokens: number;
    output_tokens: number;
    created_at: string;
  }>;
  return rows.map((r) => ({
    entryId: r.entry_id,
    memberId: r.member_id,
    provider: r.provider,
    kind: r.kind,
    deltaUnits: r.delta_units,
    balanceAfter: r.balance_after,
    keySource: r.key_source,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    createdAt: r.created_at,
  }));
}

function sanitizeClientText(text: string, secretKey: string): string {
  const withoutExact = secretKey ? text.split(secretKey).join('[REDACTED]') : text;
  return redactSecretText(withoutExact);
}

export async function invokeManagedProviderProxy(
  deps: ManagedProviderProxyDeps,
  req: ManagedProxyRequest,
): Promise<ManagedProxyOutcome> {
  ensureCreditLedgerSchema(deps.db);
  const currentBalance = getMemberCreditBalance(deps.db, req.memberId);

  // 1. BYOK precedence: member's own key runs directly with zero managed credit deduction
  const byokKey = deps.resolveMemberByokKey(req.memberId, req.provider);
  if (byokKey) {
    const res = await deps.invokeUpstream({
      provider: req.provider,
      apiKey: byokKey,
      prompt: req.prompt,
    });
    if (!res.ok) {
      return {
        ok: false,
        mode: 'provider-error',
        reason: 'upstream-provider-failed',
        creditsCharged: 0,
        remainingUnits: currentBalance,
        errorCode: res.errorCode ?? 'upstream_error',
      };
    }
    return {
      ok: true,
      mode: 'byok',
      outputText: sanitizeClientText(res.outputText ?? '', byokKey),
      creditsCharged: 0,
      remainingUnits: currentBalance,
      ledgerEntryId: null,
    };
  }

  // 2. Managed credit mode: zero/insufficient balance -> keyless downgrade + recharge card
  const minUnits = deps.estimateMinimumUnits(req.provider);
  if (currentBalance <= 0) {
    return {
      ok: false,
      mode: 'keyless-degraded',
      reason: 'zero-balance',
      creditsCharged: 0,
      remainingUnits: 0,
      topUpCard: {
        kind: 'credit-top-up-card',
        reason: 'zero-balance',
        memberId: req.memberId,
        remainingUnits: 0,
        message: '크레딧 잔액이 0입니다. 키리스 모드로 전환되었으며 크레딧 충전 또는 본인 키(BYOK) 등록 후 계속할 수 있습니다.',
      },
    };
  }
  if (currentBalance < minUnits) {
    return {
      ok: false,
      mode: 'keyless-degraded',
      reason: 'insufficient-balance',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      topUpCard: {
        kind: 'credit-top-up-card',
        reason: 'insufficient-balance',
        memberId: req.memberId,
        remainingUnits: currentBalance,
        message: '크레딧 잔액이 부족합니다. 크레딧을 충전하거나 본인 키(BYOK)를 등록해 주세요.',
      },
    };
  }
  if (req.maxCreditUnitsPerCall !== undefined && minUnits > req.maxCreditUnitsPerCall) {
    return {
      ok: false,
      mode: 'keyless-degraded',
      reason: 'call-limit-exceeded',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      topUpCard: {
        kind: 'credit-top-up-card',
        reason: 'call-limit-exceeded',
        memberId: req.memberId,
        remainingUnits: currentBalance,
        message: '호출당 크레딧 한도를 초과했습니다. 한도를 조정하거나 크레딧을 확인해 주세요.',
      },
    };
  }

  // 3. Resolve Elanous vault key (never leaves proxy boundary)
  const managedKey = deps.resolveManagedVaultKey(req.provider);
  if (!managedKey) {
    return {
      ok: false,
      mode: 'provider-error',
      reason: 'managed-key-unavailable',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      errorCode: 'managed_key_missing',
    };
  }

  let upstream: UpstreamProviderCallResult;
  try {
    upstream = await deps.invokeUpstream({
      provider: req.provider,
      apiKey: managedKey,
      prompt: req.prompt,
    });
  } catch {
    return {
      ok: false,
      mode: 'provider-error',
      reason: 'upstream-provider-failed',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      errorCode: 'upstream_exception',
    };
  }

  // Never deduct credits on failed provider call
  if (!upstream.ok) {
    return {
      ok: false,
      mode: 'provider-error',
      reason: 'upstream-provider-failed',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      errorCode: upstream.errorCode ?? 'upstream_failed',
    };
  }

  const usage: ProviderUsageMetrics = upstream.usage ?? { inputTokens: 0, outputTokens: 0 };
  const meteredUnits = Math.max(0, Math.ceil(deps.meterCreditUnits(req.provider, usage)));
  if (req.maxCreditUnitsPerCall !== undefined && meteredUnits > req.maxCreditUnitsPerCall) {
    return {
      ok: false,
      mode: 'keyless-degraded',
      reason: 'call-limit-exceeded',
      creditsCharged: 0,
      remainingUnits: currentBalance,
      topUpCard: {
        kind: 'credit-top-up-card',
        reason: 'call-limit-exceeded',
        memberId: req.memberId,
        remainingUnits: currentBalance,
        message: '측정된 사용량이 호출당 크레딧 한도를 초과했습니다.',
      },
    };
  }

  const charge = Math.min(currentBalance, meteredUnits);
  const nextBalance = currentBalance - charge;
  const entryId = `crd-${randomUUID().slice(0, 12)}`;

  deps.db
    .prepare('UPDATE member_credit_accounts SET balance_units = ?, updated_at = ? WHERE member_id = ?')
    .run(nextBalance, req.nowIso, req.memberId);

  deps.db
    .prepare(
      `INSERT INTO member_credit_ledger
       (entry_id, member_id, provider, kind, delta_units, balance_after, key_source, input_tokens, output_tokens, created_at)
       VALUES (?, ?, ?, 'deduct', ?, ?, 'managed-vault', ?, ?, ?)`,
    )
    .run(entryId, req.memberId, req.provider, -charge, nextBalance, usage.inputTokens, usage.outputTokens, req.nowIso);

  return {
    ok: true,
    mode: 'managed-credit',
    outputText: sanitizeClientText(upstream.outputText ?? '', managedKey),
    creditsCharged: charge,
    remainingUnits: nextBalance,
    ledgerEntryId: entryId,
  };
}
