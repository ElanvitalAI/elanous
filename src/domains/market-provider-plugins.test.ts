// MKT-PROVIDER-PLUGINS (0.4.13 P1 · MARKET-EVENT-GRAPH §4):
// Verifies:
//   1. All 10 market provider plugins pass strict manifest validation (0 secret values, explicit net:<domain>, 0 net:*).
//   2. KIS VTS strictly uses `cred:kis-vts.*` & `KIS_VTS_*` (never shares `cred:kis.*` with real account).
//   3. Dual-source resolution prefers `eln secret` -> declared `env`, logs ONLY `source=secret|env|missing` (0 raw values),
//      and marks missing-credential providers `installed-inactive` with exact user guidance.
//   4. Per-provider governor enforces minute rate limit and daily budget fail-closed.
//   5. `packs/elanous-markets/plugin.json` contains zero wildcard `net:*` capabilities.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  getMarketProviderPlugin,
  MARKET_PROVIDER_PLUGINS,
  MarketProviderGovernor,
  resolveProviderActivation,
  validateMarketProviderManifest,
} from './market-provider-plugins.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');

describe('MKT-PROVIDER-PLUGINS (0.4.13 P1): 10 market provider plugins, secret->env resolution & governor', () => {
  test('catalog contains all 10 providers and every manifest passes strict egress/isolation/governor validation', () => {
    expect(MARKET_PROVIDER_PLUGINS).toHaveLength(10);
    const ids = MARKET_PROVIDER_PLUGINS.map((p) => p.id);
    expect(ids).toEqual([
      'provider-eodhd',
      'provider-kis-real',
      'provider-kis-vts',
      'provider-krx',
      'provider-omni-market',
      'provider-firecrawl',
      'provider-tavily',
      'provider-grok-x',
      'provider-apify',
      'provider-aside',
    ]);

    for (const manifest of MARKET_PROVIDER_PLUGINS) {
      const check = validateMarketProviderManifest(manifest);
      expect(check).toEqual({ ok: true, errors: [] });
      expect(manifest.egress.some((e) => e.includes('*'))).toBe(false);
    }

    // KIS VTS isolation: real KIS secrets must be rejected if declared on provider-kis-vts
    const badVts = {
      ...getMarketProviderPlugin('provider-kis-vts'),
      credentials: [{ secretId: 'cred:kis.app_key', envVars: ['KIS_APP_KEY'], required: true }],
    };
    const badVtsRes = validateMarketProviderManifest(badVts);
    expect(badVtsRes.ok).toBe(false);
    expect(badVtsRes.errors.some((e) => e.includes('cred:kis-vts.*'))).toBe(true);

    // Wildcard egress `net:*` must be rejected fail-closed
    const badEgress = {
      ...getMarketProviderPlugin('provider-eodhd'),
      egress: ['net:*'],
    };
    const badEgressRes = validateMarketProviderManifest(badEgress);
    expect(badEgressRes.ok).toBe(false);
    expect(badEgressRes.errors.some((e) => e.includes('wildcard egress forbidden'))).toBe(true);
  });

  test('resolves credentials in secret -> env order without exposing raw values and marks missing providers installed-inactive', () => {
    const tavily = getMarketProviderPlugin('provider-tavily');
    const omni = getMarketProviderPlugin('provider-omni-market');
    const aside = getMarketProviderPlugin('provider-aside');

    // 1. Both secret and env present -> secret wins (`source: 'secret'`), zero raw secret text in output
    const secretVal = 'super-sensitive-value-99999';
    const fromSecret = resolveProviderActivation(tavily, {
      secrets: { hasSecret: (id) => id === 'secret:tavily' },
      env: { TAVILY_KEY: secretVal },
    });
    expect(fromSecret.status).toBe('active');
    expect(fromSecret.credentials).toEqual([{ secretId: 'secret:tavily', resolved: true, source: 'secret' }]);
    expect(JSON.stringify(fromSecret)).not.toContain(secretVal);

    // 2. Secret absent, fallback alias env var present (`TAVILY_API_KEY`) -> env wins (`source: 'env'`)
    const fromEnv = resolveProviderActivation(tavily, {
      secrets: { hasSecret: () => false },
      env: { TAVILY_API_KEY: secretVal },
    });
    expect(fromEnv.status).toBe('active');
    expect(fromEnv.credentials).toEqual([
      { secretId: 'secret:tavily', resolved: true, source: 'env', envVarUsed: 'TAVILY_API_KEY' },
    ]);
    expect(JSON.stringify(fromEnv)).not.toContain(secretVal);

    // 3. Both absent -> `installed-inactive` with exact guidance citing `eln secret set` & env var
    const missing = resolveProviderActivation(omni, {
      secrets: { hasSecret: () => false },
      env: { FRED_API_KEY: 'present-fred' }, // ECOS_API_KEY still missing
    });
    expect(missing.status).toBe('installed-inactive');
    expect(missing.guidance).toContain('provider-omni-market 비활성');
    expect(missing.guidance).toContain('eln secret set cred:ecos.api_key');
    expect(missing.guidance).toContain('ECOS_API_KEY');

    // 4. Aside requires 0 secrets -> active out of the box
    const asideState = resolveProviderActivation(aside);
    expect(asideState).toEqual({ providerId: 'provider-aside', status: 'active', credentials: [], guidance: null });
  });

  test('MarketProviderGovernor enforces per-minute rate limit and daily budget fail-closed', () => {
    const governor = new MarketProviderGovernor();
    const tiny = {
      ...getMarketProviderPlugin('provider-apify'),
      governor: { requestsPerMinute: 2, dailyCallCap: 3 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (governor unit test)
    };
    const t0 = Date.parse('2026-12-01T12:00:00.000Z');
    expect(governor.consume(tiny, t0)).toEqual({ allowed: true, remainingMinute: 1, remainingDaily: 2 });
    expect(governor.consume(tiny, t0 + 1_000)).toEqual({ allowed: true, remainingMinute: 0, remainingDaily: 1 });
    // 3rd call within same minute hits per-minute rate-limit
    expect(governor.consume(tiny, t0 + 2_000)).toEqual({ allowed: false, reason: 'rate-limit' });
    // Next minute allows 3rd daily call, then 4th hits daily-budget
    expect(governor.consume(tiny, t0 + 61_000)).toEqual({ allowed: true, remainingMinute: 1, remainingDaily: 0 }); // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (next minute window)
    expect(governor.consume(tiny, t0 + 122_000)).toEqual({ allowed: false, reason: 'daily-budget' }); // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (subsequent minute window)
  });

  test('packs/elanous-markets/plugin.json narrows legacy net:* to explicit market provider domains', () => {
    const raw = JSON.parse(readFileSync(resolve(REPO_ROOT, 'packs/elanous-markets/plugin.json'), 'utf8')) as {
      extensions: { 'ai.elanous': { capabilities: string[] } };
    };
    const caps = raw.extensions['ai.elanous'].capabilities;
    expect(caps).not.toContain('net:*');
    expect(caps).toContain('net:eodhd.com');
    expect(caps).toContain('net:openapivts.koreainvestment.com:29443');
    expect(caps).toContain('net:api.stlouisfed.org');
    expect(caps).toContain('net:ecos.bok.or.kr');
  });
});
