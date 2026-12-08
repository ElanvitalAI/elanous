import { describe, expect, test } from 'bun:test';
import {
  runGuardianKeyRenewTick,
  type ExpiringCredential,
  type GuardianKeyRenewActionRecord,
  type GuardianKeyRenewReceipt,
} from './guardian-key-renew.js';

const NOW_MS = Date.UTC(2026, 11, 8, 8, 30, 0);

describe('GUARDIAN-ORGANS-FOUR-4: runGuardianKeyRenewTick', () => {
  test('expired CLI credential triggers CLI self-refresh and records action + receipt within one tick', () => {
    const actions: GuardianKeyRenewActionRecord[] = [];
    const receipts: GuardianKeyRenewReceipt[] = [];
    const refreshed: string[] = [];

    const credentials: ExpiringCredential[] = [
      { id: 'codex:default', provider: 'openai-codex', expiresAtMs: NOW_MS - 60_000, cliOwned: true },
      { id: 'anthropic:fresh', provider: 'anthropic', expiresAtMs: NOW_MS + 100 * 60 * 60_000, cliOwned: true },
      { id: 'google:no-expiry', provider: 'google', expiresAtMs: null, cliOwned: true },
    ];

    const result = runGuardianKeyRenewTick(
      { credentials, nowMs: NOW_MS, warnHours: 0 },
      {
        cliSelfRefresh: (cred) => {
          refreshed.push(cred.id);
          return { ok: true, newExpiresAtMs: NOW_MS + 24 * 60 * 60_000, line: `refreshed ${cred.id} via cli` };
        },
        recordAction: (entry) => { actions.push(entry); },
        recordReceipt: (entry) => { receipts.push(entry); },
      },
    );

    expect(refreshed).toEqual(['codex:default']);
    expect(result.renewedTargets).toEqual(['codex:default']);
    expect(result.skippedTargets).toEqual(['anthropic:fresh', 'google:no-expiry']);
    expect(result.failures).toEqual([]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toMatchObject({
      action: 'key-renew',
      target: 'codex:default',
      ok: true,
      actionRecorded: true,
      receiptRecorded: true,
    });
    expect(actions.map((a) => [a.action, a.target, a.kind, a.ok])).toEqual([['key-renew', 'codex:default', 'key', true]]);
    expect(receipts.map((r) => [r.action, r.target, r.kind, r.ok])).toEqual([['key-renew', 'codex:default', 'key', true]]);
  });

  test('never_auto targets and non-CLI human logins refuse without invoking self-refresh and expose write errors', () => {
    const refreshed: string[] = [];
    const result = runGuardianKeyRenewTick(
      {
        credentials: [
          { id: 'claude:owner-manual', provider: 'anthropic', expiresAtMs: NOW_MS - 1_000, cliOwned: false },
          { id: 'codex:protected', provider: 'openai-codex', expiresAtMs: NOW_MS - 1_000, cliOwned: true },
          { id: 'codex:broken', provider: 'openai-codex', expiresAtMs: NOW_MS - 1_000, cliOwned: true },
        ],
        nowMs: NOW_MS,
        warnHours: 0,
        neverAutoTargets: new Set(['codex:protected']),
      },
      {
        cliSelfRefresh: (cred) => {
          refreshed.push(cred.id);
          throw new Error('oauth endpoint timeout');
        },
        recordAction: () => { throw new Error('action log readonly'); },
        recordReceipt: () => { throw new Error('receipt log readonly'); },
      },
    );

    expect(refreshed).toEqual(['codex:broken']);
    expect(result.renewedTargets).toEqual([]);
    expect(result.outcomes.map((o) => [o.target, o.ok, o.actionRecorded, o.receiptRecorded])).toEqual([
      ['claude:owner-manual', false, false, false],
      ['codex:protected', false, false, false],
      ['codex:broken', false, false, false],
    ]);
    expect(result.failures).toHaveLength(6);
  });
});
