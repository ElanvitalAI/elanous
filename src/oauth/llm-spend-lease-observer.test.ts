import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendSpendObservation } from '../nexus/llm-spend-policy/observations.js';
import { appendSettledSpend, readSettledSpend, summarizeSettledSpend } from '../nexus/llm-spend-policy/settle-ledger.js';
import { writeStoredSpendPolicy } from '../nexus/llm-spend-policy/store.js';
import { setTestStateRoot } from '../nexus/paths.js';
import { defaultSpendPolicyDoc } from '../nexus/llm-spend-policy/schema.js';
import { settleLlmCall } from './llm-call-gate.js';
import { runLiveGate } from './llm-call-live.js';
import { observeVaultLeasesForPolicy } from './llm-spend-lease-observer.js';

let workDir: string;
let policyDir: string;
let vaultRoot: string;

const baseTime = new Date(Date.UTC(2026, 11, 1, 4, 0, 0));
const futureIso = new Date(baseTime.getTime() + 2 * 60 * 60 * 1000).toISOString(); // Source: #41300 2h future lease expiry.
const pastIso = new Date(baseTime.getTime() - 60 * 1000).toISOString(); // Source: #41300 1m expired lease.

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'llm-spend-lease-'));
  policyDir = join(workDir, 'nexus', 'llm-spend-policy');
  vaultRoot = join(workDir, 'vault-root');
  mkdirSync(policyDir, { recursive: true });
  mkdirSync(vaultRoot, { recursive: true });
});

afterEach(() => {
  setTestStateRoot(null);
  rmSync(workDir, { recursive: true, force: true });
});

describe('LLM-SPEND-LEASE-ISSUE — vault lease observer & settle ledger', () => {
  test('observes consumer mirror lease, secret-leases.json ledger, owner-host OAuth entry, and static credit lease meta without exposing secrets', () => {
    // 1) Mirror lease for codex-default in auth.json + owner entry for codex-alt
    writeFileSync(
      join(vaultRoot, 'auth.json'),
      JSON.stringify({
        providers: {
          'openai-codex': {
            tokens: { accessToken: 'opaque-access-placeholder' },
            lease: {
              leaseId: 'lease-codex-default-1',
              kind: 'oauth',
              provider: 'codex',
              owner: 'host-primary',
              issuedAt: baseTime.getTime() - 60_000,
              expiresAt: Date.parse(futureIso),
            },
          },
          'openai-codex:alt': {
            tokens: { accessToken: 'opaque-owner-access', refreshToken: 'opaque-owner-refresh' },
            expiresAt: Date.parse(futureIso),
          },
        },
      }),
      'utf8',
    );

    // 2) Static credit lease meta for openrouter
    mkdirSync(join(vaultRoot, 'secrets-lease', 'meta'), { recursive: true });
    writeFileSync(
      join(vaultRoot, 'secrets-lease', 'meta', 'openrouter_api_key.json'),
      JSON.stringify({
        leaseId: 'static-or-1',
        kind: 'static',
        id: 'openrouter',
        cacheName: 'openrouter_api_key',
        expiresAt: futureIso,
      }),
      'utf8',
    );

    const policy = {
      ...defaultSpendPolicyDoc(),
      providers: {
        'codex-default': { kind: 'subscription' as const, provider: 'openai-codex', vault: 'oauth:codex:default', window: { hours: 5 }, capPct: 95, onExhausted: ['codex-alt', 'openrouter', 'stop'] }, // Source: #41300 mirrors defaultSpendPolicyDoc 5h subscription window.
        'codex-alt': { kind: 'subscription' as const, provider: 'openai-codex', vault: 'oauth:codex:alt', window: { hours: 5 }, capPct: 80, onExhausted: ['openrouter', 'stop'] }, // Source: #41300 mirrors defaultSpendPolicyDoc 5h subscription window.
        openrouter: { kind: 'credit' as const, provider: 'openrouter', spendCap: { dailyUsd: 10 }, models: ['openrouter/test/model'] },
      },
    };

    const states = observeVaultLeasesForPolicy(policy, { roots: [vaultRoot], now: () => baseTime });
    const byRow = new Map(states.map((s) => [s.row, s.lease]));
    expect(byRow.get('codex-default')).toEqual({ leaseId: 'lease-codex-default-1', expiresAt: futureIso });
    expect(byRow.get('codex-alt')).toEqual({ leaseId: 'owner:codex:alt', expiresAt: futureIso });
    expect(byRow.get('openrouter')).toEqual({ leaseId: 'static-or-1', expiresAt: futureIso });
    expect(JSON.stringify(states)).not.toContain('opaque-access-placeholder');
    expect(JSON.stringify(states)).not.toContain('opaque-owner-refresh');
  });

  test('revoked and expired leases stay fail-closed (never treated as active)', () => {
    writeFileSync(
      join(vaultRoot, 'secret-leases.json'),
      JSON.stringify({
        version: 1,
        leases: [
          {
            leaseId: 'lease-revoked-1',
            kind: 'oauth',
            provider: 'codex',
            account: 'default',
            target: { kind: 'config-dir', path: vaultRoot },
            owner: 'host-primary',
            issuedAt: baseTime.getTime() - 120_000,
            expiresAt: Date.parse(futureIso),
            revokedAt: baseTime.getTime() - 10_000,
          },
        ],
      }),
      'utf8',
    );
    mkdirSync(join(vaultRoot, 'secrets-lease', 'meta'), { recursive: true });
    writeFileSync(
      join(vaultRoot, 'secrets-lease', 'meta', 'openrouter_api_key.json'),
      JSON.stringify({ leaseId: 'static-or-expired', cacheName: 'openrouter_api_key', expiresAt: pastIso }),
      'utf8',
    );

    const policy = {
      ...defaultSpendPolicyDoc(),
      providers: {
        'codex-default': { kind: 'subscription' as const, provider: 'openai-codex', vault: 'oauth:codex:default', window: { hours: 5 }, capPct: 95, onExhausted: ['stop'] }, // Source: #41300 mirrors defaultSpendPolicyDoc 5h subscription window.
        openrouter: { kind: 'credit' as const, provider: 'openrouter', spendCap: { dailyUsd: 10 }, models: ['openrouter/test/model'] },
      },
    };
    const states = observeVaultLeasesForPolicy(policy, { roots: [vaultRoot], now: () => baseTime });
    const byRow = new Map(states.map((s) => [s.row, s.lease]));
    expect(byRow.get('codex-default')).toEqual({ leaseId: null, reason: 'revoked' });
    expect(byRow.get('openrouter')).toEqual({ leaseId: 'static-or-expired', expiresAt: pastIso });
  });

  test('runLiveGate picks leased codex row with 0 no-lease-fallback, and credit calls settle into spend-settle.jsonl and enforce daily cap', async () => {
    await writeStoredSpendPolicy({
      actor: 'test',
      dir: policyDir,
      document: {
        providers: {
          'codex-default': { kind: 'subscription', provider: 'openai-codex', vault: 'oauth:codex:default', window: { hours: 5 }, capPct: 95, onExhausted: ['openrouter', 'stop'] }, // Source: #41300 mirrors defaultSpendPolicyDoc 5h subscription window.
          openrouter: { kind: 'credit', provider: 'openrouter', spendCap: { dailyUsd: 2 }, models: ['openrouter/test/model'] },
        },
        roles: {
          review: { creditOk: true, prefer: ['openrouter/test/model'] },
        },
        fallbackOrder: ['codex-default', 'openrouter'],
      },
    });

    // Write valid codex-default lease + valid openrouter static lease
    writeFileSync(
      join(vaultRoot, 'secret-leases.json'),
      JSON.stringify({
        version: 1,
        leases: [
          {
            leaseId: 'lease-codex-live-1',
            kind: 'oauth',
            provider: 'codex',
            account: 'default',
            target: { kind: 'config-dir', path: vaultRoot },
            owner: 'host-primary',
            issuedAt: baseTime.getTime() - 60_000,
            expiresAt: Date.parse(futureIso),
          },
        ],
      }),
      'utf8',
    );
    mkdirSync(join(vaultRoot, 'secrets-lease', 'meta'), { recursive: true });
    writeFileSync(
      join(vaultRoot, 'secrets-lease', 'meta', 'openrouter_api_key.json'),
      JSON.stringify({ leaseId: 'static-or-live-1', cacheName: 'openrouter_api_key', expiresAt: futureIso }),
      'utf8',
    );

    // Record fresh measured window (15% used) for codex-default + measured balance ($50) for openrouter
    await appendSpendObservation(
      { id: 'win-1', row: 'codex-default', provider: 'openai-codex', kind: 'window', source: 'real', observedAt: baseTime.toISOString(), usedPct: 15 },
      policyDir,
    );
    await appendSpendObservation(
      { id: 'bal-1', row: 'openrouter', provider: 'openrouter', kind: 'balance', source: 'real', observedAt: baseTime.toISOString(), usd: 50 },
      policyDir,
    );

    // 1) Codex row gets leased and chosen -> outcome 'go', ZERO no-lease-fallback
    const g1 = await runLiveGate(
      { role: 'review', location: 'host', estimateUsd: 0.5, actor: 'hand-test' },
      { policyDir, now: () => baseTime, vaultLeases: { roots: [vaultRoot], now: () => baseTime }, lowBalanceMailer: async () => {} },
    );
    expect(g1.outcome).toBe('go');
    if (g1.outcome === 'go') {
      expect(g1.row).toBe('codex-default');
      await settleLlmCall(g1.handle, { status: 'ok' });
    }

    // 2) Exhaust codex-default (100% used) -> gate falls over to openrouter credit row -> settles $1.50 into spend-settle.jsonl
    await appendSpendObservation(
      { id: 'win-2', row: 'codex-default', provider: 'openai-codex', kind: 'window', source: 'real', observedAt: baseTime.toISOString(), usedPct: 100 },
      policyDir,
    );
    const g2 = await runLiveGate(
      { role: 'review', location: 'host', models: ['openrouter/test/model'], estimateUsd: 1.5, actor: 'hand-test' },
      { policyDir, now: () => baseTime, vaultLeases: { roots: [vaultRoot], now: () => baseTime }, lowBalanceMailer: async () => {} },
    );
    expect(g2.outcome).toBe('go');
    if (g2.outcome === 'go') {
      expect(g2.row).toBe('openrouter');
      const settled = await settleLlmCall(g2.handle, { status: 'ok', actualUsd: 1.5 });
      expect(settled.committed).toBe(true);
      expect(settled.spendRecorded).toBe(true);
    }

    const settledRows = await readSettledSpend(policyDir);
    expect(settledRows).toHaveLength(1);
    expect(settledRows[0]).toMatchObject({ row: 'openrouter', role: 'review', usd: 1.5 });

    // 3) Next credit call estimating $0.75 exceeds dailyUsd ($1.50 + $0.75 = $2.25 > $2.00) -> stop!
    const g3 = await runLiveGate(
      { role: 'review', location: 'host', models: ['openrouter/test/model'], estimateUsd: 0.75, actor: 'hand-test' },
      { policyDir, now: () => baseTime, vaultLeases: { roots: [vaultRoot], now: () => baseTime }, lowBalanceMailer: async () => {} },
    );
    expect(g3.outcome).toBe('stop');
    if (g3.outcome === 'stop') {
      expect(g3.reason).toContain('spend-cap-exceeded:today');
    }
  });

  test('summarizeSettledSpend aggregates today, month, and byRole totals accurately', async () => {
    await appendSettledSpend({ callId: 'c1', at: baseTime.toISOString(), row: 'openrouter', role: 'review', usd: 0.4 }, policyDir);
    await appendSettledSpend({ callId: 'c2', at: baseTime.toISOString(), row: 'openrouter', role: 'authoring', usd: 0.6 }, policyDir);
    const rows = await readSettledSpend(policyDir);
    const policy = defaultSpendPolicyDoc();
    const summary = summarizeSettledSpend(policy, rows, baseTime);
    const or = summary.find((s) => s.row === 'openrouter')!;
    expect(or.spend).toMatchObject({
      todayUsd: 1,
      monthUsd: 1,
      byRole: { review: { todayUsd: 0.4, monthUsd: 0.4 }, authoring: { todayUsd: 0.6, monthUsd: 0.6 } },
    });
  });
});
