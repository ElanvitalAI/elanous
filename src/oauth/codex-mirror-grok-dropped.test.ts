import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectProviderAccessMirrors,
  collectProviderAccessMirrorsWithReport,
  formatProviderMirrorSummary,
  loadProviderAccessMirrorPolicy,
} from './provider-access-mirror.js';
import { refreshGrokSubscriptionToken } from '../grok/credential.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('CODEX-MIRROR-GROK-DROPPED regression and policy guards', () => {
  test('declarative policy keeps Grok mirror floor below 2h refresh threshold while forbidding refresh token copy', () => {
    const policy = loadProviderAccessMirrorPolicy();
    expect(policy.policyId).toBe('codex-mirror-grok-policy');
    expect(policy.neverCopyRefreshToken).toBe(true);
    expect(policy.grokMinMirrorLifetimeMs < policy.grokRefreshBelowMs).toBe(true);
  });

  test('live Grok token with ~69m remaining (below old 2h cutoff) is included in providers=grok without refresh_token', () => {
    const policy = loadProviderAccessMirrorPolicy();
    const home = mkdtempSync(join(tmpdir(), 'codex-mirror-grok-live-'));
    temps.push(home);
    mkdirSync(join(home, '.grok'), { recursive: true });

    const now = Date.now();
    // Mid-window lifetime strictly between grokMinMirrorLifetimeMs (15m) and grokRefreshBelowMs (2h).
    const midWindowRemaining = Math.floor((policy.grokMinMirrorLifetimeMs + policy.grokRefreshBelowMs) / 2);
    writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({
      'https://auth.x.ai::synthetic-scope': {
        key: 'grok-live-access-token',
        expires_at: new Date(now + midWindowRemaining).toISOString(),
        refresh_token: 'never-ship-refresh-token',
        user_id: 'synthetic-user-1',
      },
    }));

    const mirrors = collectProviderAccessMirrors({ home, now });
    expect(mirrors.map((m) => m.provider)).toEqual(['grok']);
    expect(mirrors[0]!.access).toBe('grok-live-access-token');
    expect(JSON.stringify(mirrors)).not.toContain('never-ship-refresh-token');

    const report = collectProviderAccessMirrorsWithReport({ home, now });
    expect(formatProviderMirrorSummary(report)).toBe('providers=grok');
  });

  test('owner autoRefreshGrok refreshes near-expiry Grok token once and includes grok in providers', () => {
    const policy = loadProviderAccessMirrorPolicy();
    const home = mkdtempSync(join(tmpdir(), 'codex-mirror-grok-refresh-'));
    temps.push(home);
    mkdirSync(join(home, '.grok'), { recursive: true });

    const now = Date.now();
    const authPath = join(home, '.grok', 'auth.json');
    // Token is about to expire (half of grokMinMirrorLifetimeMs left).
    writeFileSync(authPath, JSON.stringify({
      'https://auth.x.ai::synthetic-scope': {
        key: 'grok-stale-access',
        expires_at: new Date(now + Math.floor(policy.grokMinMirrorLifetimeMs / 2)).toISOString(),
        refresh_token: 'owner-only-refresh',
        user_id: 'synthetic-user-2',
      },
    }));

    // Without refresh, stale token is skipped cleanly with reason='expiring'.
    const before = collectProviderAccessMirrorsWithReport({ home, now, autoRefreshGrok: false });
    expect(before.mirrors.map((m) => m.provider)).toEqual([]);
    expect(before.skipped.find((s) => s.provider === 'grok')?.reason).toBe('expiring');

    // With owner autoRefreshGrok enabled, refresh runs once and refreshed access token is mirrored.
    let refreshCalls = 0;
    const after = collectProviderAccessMirrorsWithReport({
      home,
      now,
      autoRefreshGrok: true,
      refreshGrok: () => {
        refreshCalls += 1;
        writeFileSync(authPath, JSON.stringify({
          'https://auth.x.ai::synthetic-scope': {
            key: 'grok-refreshed-access',
            expires_at: new Date(now + policy.grokRefreshBelowMs * 3).toISOString(),
            refresh_token: 'owner-only-refresh',
            user_id: 'synthetic-user-2',
          },
        }));
        return 'refreshed';
      },
    });
    expect(refreshCalls).toBe(1);
    expect(after.grokRefreshOutcome).toBe('refreshed');
    expect(after.mirrors.map((m) => m.provider)).toEqual(['grok']);
    expect(after.mirrors[0]!.access).toBe('grok-refreshed-access');
    expect(JSON.stringify(after)).not.toContain('owner-only-refresh');
    expect(formatProviderMirrorSummary(after)).toBe('providers=grok');
  });

  test('when owner refresh returns unchanged on a still-live token above floor, grok is still mirrored', () => {
    const policy = loadProviderAccessMirrorPolicy();
    const home = mkdtempSync(join(tmpdir(), 'codex-mirror-grok-unchanged-'));
    temps.push(home);
    mkdirSync(join(home, '.grok'), { recursive: true });

    const now = Date.now();
    const midWindowRemaining = Math.floor((policy.grokMinMirrorLifetimeMs + policy.grokRefreshBelowMs) / 2);
    writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({
      'https://auth.x.ai::synthetic-scope': {
        key: 'grok-still-live-access',
        expires_at: new Date(now + midWindowRemaining).toISOString(),
        refresh_token: 'owner-only-refresh',
      },
    }));

    let refreshCalls = 0;
    const report = collectProviderAccessMirrorsWithReport({
      home,
      now,
      autoRefreshGrok: true,
      refreshGrok: () => {
        refreshCalls += 1;
        return 'unchanged';
      },
    });
    expect(refreshCalls).toBe(1);
    expect(report.grokRefreshOutcome).toBe('unchanged');
    expect(report.mirrors.map((m) => m.provider)).toEqual(['grok']);
    expect(report.mirrors[0]!.access).toBe('grok-still-live-access');
  });

  test('refreshGrokSubscriptionToken executes grok models inside 15m-2h window and formatProviderMirrorSummary surfaces skip reasons', () => {
    const policy = loadProviderAccessMirrorPolicy();
    const home = mkdtempSync(join(tmpdir(), 'codex-mirror-grok-exec-'));
    temps.push(home);
    mkdirSync(join(home, '.grok'), { recursive: true });

    const now = Date.now();
    const authPath = join(home, '.grok', 'auth.json');
    const midWindowRemaining = Math.floor((policy.grokMinMirrorLifetimeMs + policy.grokRefreshBelowMs) / 2);
    writeFileSync(authPath, JSON.stringify({
      'https://auth.x.ai::synthetic-scope': {
        key: 'grok-before-exec',
        expires_at: new Date(now + midWindowRemaining).toISOString(),
        refresh_token: 'owner-only-refresh',
      },
    }));

    const invoked: string[][] = [];
    const report = collectProviderAccessMirrorsWithReport({
      home,
      now,
      autoRefreshGrok: true,
      refreshGrok: () => refreshGrokSubscriptionToken({
        home,
        requireRefreshToken: true,
        requiredValidityMs: policy.grokRefreshBelowMs,
        nowMs: now,
        execImpl: (cmd, args) => {
          invoked.push([cmd, ...args]);
          writeFileSync(authPath, JSON.stringify({
            'https://auth.x.ai::synthetic-scope': {
              key: 'grok-after-exec',
              expires_at: new Date(now + policy.grokRefreshBelowMs * 3).toISOString(),
              refresh_token: 'owner-only-refresh',
            },
          }));
        },
      }),
    });
    expect(invoked).toEqual([['grok', 'models']]);
    expect(report.grokRefreshOutcome).toBe('refreshed');
    expect(report.mirrors[0]?.access).toBe('grok-after-exec');
    expect(formatProviderMirrorSummary(report)).toBe('providers=grok');

    // Expiring token without refresh surfaces explicit skip reason in summary output.
    writeFileSync(authPath, JSON.stringify({
      'https://auth.x.ai::hq-mirror': {
        key: 'grok-expiring-mirror',
        expires_at: new Date(now + Math.floor(policy.grokMinMirrorLifetimeMs / 2)).toISOString(),
        refresh_token: '',
      },
    }));
    const skippedReport = collectProviderAccessMirrorsWithReport({ home, now, autoRefreshGrok: true });
    expect(skippedReport.grokRefreshOutcome).toBeUndefined();
    expect(formatProviderMirrorSummary(skippedReport)).toBe('providers=없음 · provider건너뜀=grok(expiring)');

    // Multi-scope regression: a newer `hq-mirror` or refreshless scope must NOT prevent refreshing
    // an expiring refreshable owner scope.
    writeFileSync(authPath, JSON.stringify({
      'https://auth.x.ai::hq-mirror': {
        key: 'grok-mirror-copy',
        expires_at: new Date(now + policy.grokRefreshBelowMs - 60_000).toISOString(),
        refresh_token: '',
      },
      'https://auth.x.ai::owner-scope': {
        key: 'grok-owner-expiring',
        expires_at: new Date(now + Math.floor(policy.grokMinMirrorLifetimeMs / 2)).toISOString(),
        refresh_token: 'owner-refresh-secret',
      },
    }));
    let multiScopeRefreshCalls = 0;
    const multiReport = collectProviderAccessMirrorsWithReport({
      home,
      now,
      autoRefreshGrok: true,
      refreshGrok: () => {
        multiScopeRefreshCalls += 1;
        writeFileSync(authPath, JSON.stringify({
          'https://auth.x.ai::hq-mirror': {
            key: 'grok-mirror-copy',
            expires_at: new Date(now + policy.grokRefreshBelowMs - 60_000).toISOString(),
            refresh_token: '',
          },
          'https://auth.x.ai::owner-scope': {
            key: 'grok-owner-refreshed',
            expires_at: new Date(now + policy.grokRefreshBelowMs * 3).toISOString(),
            refresh_token: 'owner-refresh-secret',
          },
        }));
        return 'refreshed';
      },
    });
    expect(multiScopeRefreshCalls).toBe(1);
    expect(multiReport.grokRefreshOutcome).toBe('refreshed');
    expect(multiReport.mirrors[0]?.access).toBe('grok-owner-refreshed');
    expect(JSON.stringify(multiReport)).not.toContain('owner-refresh-secret');

    // Strict declarative policy loading: missing explicit policy path fails loudly.
    expect(() => loadProviderAccessMirrorPolicy(join(home, 'nonexistent-policy.yaml'))).toThrow('PROVIDER_MIRROR_POLICY_MISSING');
  });
});
