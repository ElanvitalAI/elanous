// CREDIT-MANAGED-PROVIDER-KEYS (0.4.16):
// Simulates friction-zero managed provider proxy & SQLite credit deduction ledger across:
// (1) keyless user calls via managed vault key -> usage metering + atomic credit deduction + zero key leak,
// (2) BYOK precedence (member key wins, zero credit charged),
// (3) zero balance -> keyless degradation + top-up card,
// (4) per-call credit limit cap enforcement, and
// (5) upstream provider outage -> zero credit charged.

import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  getMemberCreditBalance,
  grantMemberCredits,
  invokeManagedProviderProxy,
  readMemberCreditLedger,
  type ManagedProviderProxyDeps,
} from './managed-provider-proxy.js';

describe('CREDIT-MANAGED-PROVIDER-KEYS (0.4.16): managed provider proxy + SQLite credit ledger simulation', () => {
  test('managed vault key meters usage and deducts credits atomically with zero key leakage to client', async () => {
    const db = new Database(':memory:');
    try {
      const vaultKey = 'managed-vault-secret-xyz987654321';
      grantMemberCredits({ db, memberId: 'mem-1', units: 100, nowIso: '2026-12-01T10:00:00Z' });

      let seenUpstreamKey = '';
      const deps: ManagedProviderProxyDeps = {
        db,
        resolveMemberByokKey: () => undefined,
        resolveManagedVaultKey: () => vaultKey,
        meterCreditUnits: (_provider, usage) => Math.ceil((usage.inputTokens + usage.outputTokens) / 100),
        estimateMinimumUnits: () => 5,
        invokeUpstream: ({ apiKey }) => {
          seenUpstreamKey = apiKey;
          return {
            ok: true,
            outputText: `ok reply (echo leak test: ${apiKey})`,
            usage: { inputTokens: 1200, outputTokens: 800 },
          };
        },
      };

      const res = await invokeManagedProviderProxy(deps, {
        memberId: 'mem-1',
        provider: 'openrouter',
        prompt: 'hello',
        nowIso: '2026-12-01T10:01:00Z',
      });

      expect(seenUpstreamKey).toBe(vaultKey);
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error('expected ok');
      expect(res.mode).toBe('managed-credit');
      expect(res.creditsCharged).toBe(20);
      expect(res.remainingUnits).toBe(80);
      expect(res.outputText).not.toContain(vaultKey);
      expect(getMemberCreditBalance(db, 'mem-1')).toBe(80);

      const ledger = readMemberCreditLedger(db, 'mem-1');
      expect(ledger).toHaveLength(2);
      expect(ledger[1]).toMatchObject({
        kind: 'deduct',
        deltaUnits: -20,
        balanceAfter: 80,
        keySource: 'managed-vault',
      });
      expect(JSON.stringify(ledger)).not.toContain(vaultKey);
    } finally {
      db.close();
    }
  });

  test('BYOK key takes priority over managed credits with zero credit deduction', async () => {
    const db = new Database(':memory:');
    try {
      grantMemberCredits({ db, memberId: 'mem-byok', units: 50, nowIso: '2026-12-01T10:00:00Z' });
      let usedKey = '';

      const res = await invokeManagedProviderProxy(
        {
          db,
          resolveMemberByokKey: () => 'member-byok-key-111111111111',
          resolveManagedVaultKey: () => 'managed-vault-key-222222222222',
          meterCreditUnits: () => 15,
          estimateMinimumUnits: () => 5,
          invokeUpstream: ({ apiKey }) => {
            usedKey = apiKey;
            return { ok: true, outputText: 'byok answer', usage: { inputTokens: 500, outputTokens: 500 } };
          },
        },
        {
          memberId: 'mem-byok',
          provider: 'openrouter',
          prompt: 'hi',
          nowIso: '2026-12-01T10:02:00Z',
        },
      );

      expect(usedKey).toBe('member-byok-key-111111111111');
      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error('expected ok');
      expect(res.mode).toBe('byok');
      expect(res.creditsCharged).toBe(0);
      expect(getMemberCreditBalance(db, 'mem-byok')).toBe(50);
    } finally {
      db.close();
    }
  });

  test('simulates zero balance (keyless degradation + top-up card), call limit cap, and upstream provider failure (zero charge)', async () => {
    const db = new Database(':memory:');
    try {
      let upstreamCalls = 0;
      const baseDeps: ManagedProviderProxyDeps = {
        db,
        resolveMemberByokKey: () => undefined,
        resolveManagedVaultKey: () => 'managed-vault-key-333333333333',
        meterCreditUnits: () => 10,
        estimateMinimumUnits: () => 10,
        invokeUpstream: () => {
          upstreamCalls++;
          return { ok: false, errorCode: 'provider_503' };
        },
      };

      // 1. Zero balance -> keyless degraded + top-up card, upstream never called
      const zero = await invokeManagedProviderProxy(baseDeps, {
        memberId: 'mem-empty',
        provider: 'openrouter',
        prompt: 'test',
        nowIso: '2026-12-01T10:03:00Z',
      });
      expect(zero.ok).toBe(false);
      if (zero.ok) throw new Error('expected fail');
      expect(zero.mode).toBe('keyless-degraded');
      expect(zero.reason).toBe('zero-balance');
      expect(zero.topUpCard?.kind).toBe('credit-top-up-card');
      expect(upstreamCalls).toBe(0);

      // 2. Call limit cap exceeded -> blocked with top-up/limit card, zero charge
      grantMemberCredits({ db, memberId: 'mem-capped', units: 100, nowIso: '2026-12-01T10:03:00Z' });
      const capped = await invokeManagedProviderProxy(baseDeps, {
        memberId: 'mem-capped',
        provider: 'openrouter',
        prompt: 'test',
        maxCreditUnitsPerCall: 5, // Source: 내부 문서 `ENTERPRISE-SPACE` §4 (synthetic per-call limit)
        nowIso: '2026-12-01T10:04:00Z',
      });
      expect(capped.ok).toBe(false);
      if (capped.ok) throw new Error('expected fail');
      expect(capped.reason).toBe('call-limit-exceeded');
      expect(getMemberCreditBalance(db, 'mem-capped')).toBe(100);
      expect(upstreamCalls).toBe(0);

      // 3. Upstream provider outage -> provider-error, zero credits deducted
      const outage = await invokeManagedProviderProxy(baseDeps, {
        memberId: 'mem-capped',
        provider: 'openrouter',
        prompt: 'test',
        nowIso: '2026-12-01T10:05:00Z',
      });
      expect(outage.ok).toBe(false);
      if (outage.ok) throw new Error('expected fail');
      expect(outage.mode).toBe('provider-error');
      expect(outage.reason).toBe('upstream-provider-failed');
      expect(outage.creditsCharged).toBe(0);
      expect(getMemberCreditBalance(db, 'mem-capped')).toBe(100);
      expect(upstreamCalls).toBe(1);
    } finally {
      db.close();
    }
  });
});
