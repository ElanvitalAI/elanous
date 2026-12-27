import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decideAccountSelfCheck,
  isUsageSampleStale,
  runGuardianSupplyAccountSelfCheck,
  runLiveAccountSelfCheck,
  type GuardianSupplyActRow,
} from './llm-account-self-check.js';
import {
  LLM_USAGE_STALE_MS,
  llmUsageCachePath,
  readLlmUsageSnapshot,
  writeLlmUsageSnapshot,
  type LlmUsageSnapshot,
} from '../../statusline/sources/llm-usage.js';

describe('runLiveAccountSelfCheck', () => {
  const nowMs = Date.parse('2026-12-25T00:00:00.000Z');
  const target = { host: 'minim5', provider: 'codex', account: 'default', leased: false };

  test('staleness boundary: exact staleAfterMs is fresh; staleAfterMs + 1 is stale; null/NaN is stale', () => {
    const snapAtBoundary: LlmUsageSnapshot = { ts: nowMs - LLM_USAGE_STALE_MS, accounts: [] };
    const snapPastBoundary: LlmUsageSnapshot = { ts: nowMs - LLM_USAGE_STALE_MS - 1, accounts: [] };
    expect(isUsageSampleStale(null, nowMs)).toBe(true);
    expect(isUsageSampleStale({ ts: Number.NaN, accounts: [] }, nowMs)).toBe(true);
    expect(isUsageSampleStale(snapAtBoundary, nowMs)).toBe(false);
    expect(isUsageSampleStale(snapPastBoundary, nowMs)).toBe(true);
  });

  test('stale usage sample triggers one fresh measurement and uses refreshed result', () => {
    const root = mkdtempSync(join(tmpdir(), 'self-check-live-'));
    try {
      const path = llmUsageCachePath(root);
      writeLlmUsageSnapshot(path, {
        ts: nowMs - LLM_USAGE_STALE_MS - 1,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: 0, status: 'ok' },
          { provider: 'codex', account: 'third', usedPercent: 25, status: 'ok' },
        ],
      });
      let calls = 0;
      const refreshUsage = () => {
        calls += 1;
        writeLlmUsageSnapshot(path, {
          ts: nowMs,
          accounts: [
            { provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' },
            { provider: 'codex', account: 'third', usedPercent: 25, status: 'ok' },
          ],
        });
        return readLlmUsageSnapshot(path);
      };

      const first = runLiveAccountSelfCheck(target, { stateRoot: root, now: () => nowMs, refreshUsage });
      expect(calls).toBe(1);
      expect(first.refreshed).toBe(true);
      expect(first.refreshCount).toBe(1);
      expect(first.stale).toBe(false);
      expect(first.reading.usedPercent).toBe(100);
      expect(first.decision?.action).toEqual({ kind: 'lease', provider: 'codex', to: 'third', usedPercent: 25 });

      const second = runLiveAccountSelfCheck(target, { stateRoot: root, now: () => nowMs, refreshUsage });
      expect(calls).toBe(1);
      expect(second.refreshed).toBe(false);
      expect(second.refreshCount).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refresh returning still-stale or throwing never remeasures twice and fails closed', () => {
    let calls = 0;
    const stillStale = runLiveAccountSelfCheck(target, {
      now: () => nowMs,
      readUsage: () => ({ ts: nowMs - LLM_USAGE_STALE_MS - 5000, accounts: [{ provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' }] }),
      refreshUsage: () => {
        calls += 1;
        return { ts: nowMs - LLM_USAGE_STALE_MS - 1000, accounts: [{ provider: 'codex', account: 'default', usedPercent: 100, status: 'ok' }] };
      },
    });
    expect(calls).toBe(1);
    expect(stillStale.refreshCount).toBe(1);
    expect(stillStale.stale).toBe(true);
    expect(stillStale.reading.usedPercent).toBeNull();
    expect(stillStale.decision).toBeNull();

    let throwCalls = 0;
    const threw = runLiveAccountSelfCheck(target, {
      now: () => nowMs,
      readUsage: () => null,
      refreshUsage: () => {
        throwCalls += 1;
        throw new Error('collector failed');
      },
    });
    expect(throwCalls).toBe(1);
    expect(threw.refreshCount).toBe(1);
    expect(threw.stale).toBe(true);
    expect(threw.reading.usedPercent).toBeNull();
    expect(threw.decision).toBeNull();
  });

  test('error/unknown/empty accounts and prepaid credit accounts fail closed and do not become 0', () => {
    const empty = runLiveAccountSelfCheck(target, {
      now: () => nowMs,
      readUsage: () => ({ ts: nowMs, accounts: [] }),
      refreshUsage: () => { throw new Error('must not refresh fresh empty snapshot'); },
    });
    expect(empty.refreshed).toBe(false);
    expect(empty.reading.usedPercent).toBeNull();
    expect(empty.decision).toBeNull();

    const errRow = runLiveAccountSelfCheck(target, {
      now: () => nowMs,
      readUsage: () => ({
        ts: nowMs,
        accounts: [
          { provider: 'codex', account: 'default', usedPercent: null, status: 'error' },
          { provider: 'codex', account: 'third', usedPercent: 0, leftUsd: 50, status: 'ok' },
        ],
      }),
    });
    expect(errRow.reading.usedPercent).toBeNull();
    expect(errRow.decision).toBeNull();
  });

  test('existing decideAccountSelfCheck stays pinned', () => {
    const decision = decideAccountSelfCheck(
      { host: 'minim5', provider: 'codex', account: 'default', usedPercent: 100, leased: false },
      [
        { account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } },
        { account: 'third', status: { kind: 'subscription', weeklyUsedPercent: 40 } },
      ],
    );
    expect(decision?.action).toEqual({ kind: 'lease', provider: 'codex', to: 'third', usedPercent: 40 });
  });
});

describe('runGuardianSupplyAccountSelfCheck', () => {
  const nowMs = Date.parse('2026-12-25T01:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  const futureIso = new Date(nowMs + 86_400_000).toISOString();

  test('writes lease-transition row when tick shows exhausted account and dedupes within window', () => {
    const root = mkdtempSync(join(tmpdir(), 'self-check-guardian-'));
    try {
      const acts: GuardianSupplyActRow[] = [];
      let dispatches = 0;
      const deps = {
        nowMs,
        stateRoot: root,
        outcomeAfterMin: 20,
        accounts: {
          usageAt: nowIso,
          usage: [
            { provider: 'codex', account: 'default', usedPct: 100 },
            { provider: 'codex', account: 'third', usedPct: 30 },
          ],
          leases: [{ host: 'minim5', provider: 'codex', account: 'default', expiresAt: futureIso }],
        },
        recentActs: () => acts,
        dispatchLease: () => {
          dispatches += 1;
          return { ok: true, line: 'dispatched' };
        },
        appendAct: (row: GuardianSupplyActRow) => { acts.push(row); },
      };

      const first = runGuardianSupplyAccountSelfCheck(deps);
      expect(first.rows).toHaveLength(1);
      expect(first.rows[0]?.action).toBe('account-lease');
      expect(first.rows[0]?.target).toBe('minim5');
      expect(first.rows[0]?.ok).toBe(true);
      expect(first.rows[0]?.line).toContain('codex:default -> codex:third');
      expect(dispatches).toBe(1);

      const second = runGuardianSupplyAccountSelfCheck(deps);
      expect(second.rows).toHaveLength(0);
      expect(dispatches).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('writes account-switch row when all codex accounts are exhausted and records dispatch failure as ok=false', () => {
    const acts: GuardianSupplyActRow[] = [];
    const switched = runGuardianSupplyAccountSelfCheck({
      nowMs,
      accounts: {
        usageAt: nowIso,
        usage: [{ provider: 'codex', account: 'default', usedPct: 100 }],
        leases: [{ host: 'minim5', provider: 'codex', account: 'default', expiresAt: futureIso }],
      },
      appendAct: row => { acts.push(row); },
    });
    expect(switched.rows).toHaveLength(1);
    expect(switched.rows[0]?.action).toBe('account-switch');
    expect(switched.rows[0]?.line).toContain('codex:default -> agy');

    const failedActs: GuardianSupplyActRow[] = [];
    const failed = runGuardianSupplyAccountSelfCheck({
      nowMs,
      accounts: {
        usageAt: nowIso,
        usage: [
          { provider: 'codex', account: 'default', usedPct: 100 },
          { provider: 'codex', account: 'third', usedPct: 20 },
        ],
        leases: [{ host: 'minim5', provider: 'codex', account: 'default', expiresAt: futureIso }],
      },
      dispatchLease: () => ({ ok: false, line: 'door failed' }),
      appendAct: row => { failedActs.push(row); },
    });
    expect(failed.rows).toHaveLength(1);
    expect(failed.rows[0]?.ok).toBe(false);
  });

  test('fails closed on unobservable, stale-unrecovered, expired, or below-cap readings', () => {
    const unobs = runGuardianSupplyAccountSelfCheck({
      nowMs,
      accounts: { unobservable: 'usage missing' },
    });
    expect(unobs.rows).toHaveLength(0);

    const stale = runGuardianSupplyAccountSelfCheck({
      nowMs,
      accounts: {
        usageAt: new Date(nowMs - LLM_USAGE_STALE_MS - 1).toISOString(),
        usage: [
          { provider: 'codex', account: 'default', usedPct: 100 },
          { provider: 'codex', account: 'third', usedPct: 10 },
        ],
        leases: [{ host: 'minim5', provider: 'codex', account: 'default', expiresAt: futureIso }],
      },
      refreshUsage: () => null,
    });
    expect(stale.rows).toHaveLength(0);

    const expired = runGuardianSupplyAccountSelfCheck({
      nowMs,
      accounts: {
        usageAt: nowIso,
        usage: [
          { provider: 'codex', account: 'default', usedPct: 100 },
          { provider: 'codex', account: 'third', usedPct: 10 },
        ],
        leases: [{ host: 'minim5', provider: 'codex', account: 'default', expiresAt: new Date(nowMs - 1).toISOString() }],
      },
    });
    expect(expired.rows).toHaveLength(0);
  });
});
