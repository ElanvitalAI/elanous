// MKT-PROVIDER-PLUGINS (0.4.13 P1 · 내부 문서 `MARKET-EVENT-GRAPH` §4):
// 10 market data & intelligence provider plugins with:
//   - Secret IDs + declared env names (NEVER secret values)
//   - Explicit egress allowlists (`net:<domain>`, forbidding `net:*` fail-closed)
//   - Strict KIS VTS (`cred:kis-vts.*`) vs KIS Real (`cred:kis.*`) credential isolation
//   - Dual-source credential resolution (`eln secret` -> declared `env`), logging ONLY `source=secret|env|missing`
//   - `installed-inactive` status + actionable guidance when credentials are absent
//   - Per-provider call governor (per-minute + daily call ceilings) & simulation fixture declarations

export type MarketProviderId =
  | 'provider-eodhd'
  | 'provider-kis-real'
  | 'provider-kis-vts'
  | 'provider-krx'
  | 'provider-omni-market'
  | 'provider-firecrawl'
  | 'provider-tavily'
  | 'provider-grok-x'
  | 'provider-apify'
  | 'provider-aside';

export interface ProviderCredentialDecl {
  /** Logical secret identifier used with `eln secret set/supply/lease` (NEVER a secret value). */
  readonly secretId: string;
  /** Allowed environment variable names checked as fallback after `eln secret`. */
  readonly envVars: readonly string[];
  readonly required: boolean;
}

export interface ProviderGovernorPolicy {
  readonly requestsPerMinute: number;
  readonly dailyCallCap: number;
}

export interface MarketProviderPluginManifest {
  readonly id: MarketProviderId;
  readonly version: string;
  readonly summary: string;
  readonly credentials: readonly ProviderCredentialDecl[];
  /** Explicit egress entries (`net:<host[:port]>` or `browser:human-session`). Wildcard `net:*` is strictly forbidden. */
  readonly egress: readonly string[];
  readonly governor: ProviderGovernorPolicy;
  readonly fixturePath: string;
  readonly entitlement: {
    readonly tier: 'free' | 'paid';
    readonly riskTier: 'read-only' | 'money';
  };
  readonly dependsOn?: readonly MarketProviderId[];
  readonly readOnlyOnly?: boolean;
}

export interface CredentialSourceRecord {
  readonly secretId: string;
  readonly resolved: boolean;
  /** Strictly metadata only: NEVER records secret value, length, or prefix. */
  readonly source: 'secret' | 'env' | 'missing';
  readonly envVarUsed?: string;
}

export interface ProviderActivationState {
  readonly providerId: MarketProviderId;
  readonly status: 'active' | 'installed-inactive';
  readonly credentials: readonly CredentialSourceRecord[];
  readonly guidance: string | null;
}

export interface SecretProviderAdapter {
  /** Returns true when a secret is available via `eln secret supply/lease` (never returns the raw value to logs). */
  hasSecret(secretId: string): boolean;
}

export const MARKET_PROVIDER_PLUGINS: readonly MarketProviderPluginManifest[] = [
  {
    id: 'provider-eodhd',
    version: '1.0.0',
    summary: 'Global EOD/intraday OHLCV, fundamentals, news, FX, and commodities via EODHD',
    credentials: [{ secretId: 'cred:eodhd.api_key', envVars: ['EODHD_API_KEY'], required: true }],
    egress: ['net:eodhd.com'],
    governor: { requestsPerMinute: 60, dailyCallCap: 20_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (EODHD governor)
    fixturePath: 'sims/fixtures/providers/eodhd.json',
    entitlement: { tier: 'paid', riskTier: 'read-only' },
  },
  {
    id: 'provider-kis-real',
    version: '1.0.0',
    summary: 'Korea Investment Securities live quotes/balances (orders remain money-tier HITL only)',
    credentials: [
      { secretId: 'cred:kis.app_key', envVars: ['KIS_APP_KEY'], required: true },
      { secretId: 'cred:kis.app_secret', envVars: ['KIS_APP_SECRET'], required: true },
      { secretId: 'cred:kis.account', envVars: ['KIS_ACCOUNT'], required: true },
    ],
    egress: ['net:openapi.koreainvestment.com:9443'],
    governor: { requestsPerMinute: 20, dailyCallCap: 5_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (KIS real governor)
    fixturePath: 'sims/fixtures/providers/kis-real.json',
    entitlement: { tier: 'paid', riskTier: 'money' },
  },
  {
    id: 'provider-kis-vts',
    version: '1.0.0',
    summary: 'Korea Investment Securities paper/VTS account strictly isolated via cred:kis-vts.*',
    credentials: [
      { secretId: 'cred:kis-vts.app_key', envVars: ['KIS_VTS_APP_KEY'], required: true },
      { secretId: 'cred:kis-vts.app_secret', envVars: ['KIS_VTS_APP_SECRET'], required: true },
      { secretId: 'cred:kis-vts.account', envVars: ['KIS_VTS_ACCOUNT'], required: true },
    ],
    egress: ['net:openapivts.koreainvestment.com:29443'],
    governor: { requestsPerMinute: 20, dailyCallCap: 5_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (KIS VTS governor)
    fixturePath: 'sims/fixtures/providers/kis-vts.json',
    entitlement: { tier: 'free', riskTier: 'read-only' },
  },
  {
    id: 'provider-krx',
    version: '1.0.0',
    summary: 'KRX Data Marketplace investor flows and derivatives open interest',
    credentials: [{ secretId: 'cred:krx.api_key', envVars: ['KRX_API_KEY'], required: true }],
    egress: ['net:data-dbg.krx.co.kr'],
    governor: { requestsPerMinute: 30, dailyCallCap: 10_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (KRX governor)
    fixturePath: 'sims/fixtures/providers/krx.json',
    entitlement: { tier: 'free', riskTier: 'read-only' },
  },
  {
    id: 'provider-omni-market',
    version: '1.0.0',
    summary: 'Composite market bundle referencing provider-eodhd plus FDS, FRED, and BOK ECOS macro series',
    credentials: [
      { secretId: 'cred:fds.api_key', envVars: ['FDS_API_KEY'], required: false },
      { secretId: 'cred:fred.api_key', envVars: ['FRED_API_KEY'], required: true },
      { secretId: 'cred:ecos.api_key', envVars: ['ECOS_API_KEY'], required: true },
    ],
    egress: ['net:api.financialdatasets.ai', 'net:api.stlouisfed.org', 'net:ecos.bok.or.kr'],
    governor: { requestsPerMinute: 60, dailyCallCap: 10_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (omni-market governor)
    fixturePath: 'sims/fixtures/providers/omni-market.json',
    entitlement: { tier: 'free', riskTier: 'read-only' },
    dependsOn: ['provider-eodhd'],
  },
  {
    id: 'provider-firecrawl',
    version: '1.0.0',
    summary: 'Deep web scraping and structured document extraction via Firecrawl',
    credentials: [{ secretId: 'secret:firecrawl', envVars: ['FIRECRAWL_API_KEY'], required: true }],
    egress: ['net:api.firecrawl.dev'],
    governor: { requestsPerMinute: 30, dailyCallCap: 2_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (Firecrawl governor)
    fixturePath: 'sims/fixtures/providers/firecrawl.json',
    entitlement: { tier: 'paid', riskTier: 'read-only' },
  },
  {
    id: 'provider-tavily',
    version: '1.0.0',
    summary: 'Web and news search via Tavily',
    credentials: [{ secretId: 'secret:tavily', envVars: ['TAVILY_KEY', 'TAVILY_API_KEY'], required: true }],
    egress: ['net:api.tavily.com'],
    governor: { requestsPerMinute: 30, dailyCallCap: 1_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (Tavily governor)
    fixturePath: 'sims/fixtures/providers/tavily.json',
    entitlement: { tier: 'free', riskTier: 'read-only' },
  },
  {
    id: 'provider-grok-x',
    version: '1.0.0',
    summary: 'X/Twitter social sentiment synthesis via xAI Grok',
    credentials: [{ secretId: 'secret:xai', envVars: ['XAI_API_KEY'], required: true }],
    egress: ['net:api.x.ai'],
    governor: { requestsPerMinute: 20, dailyCallCap: 1_000 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (Grok/X governor)
    fixturePath: 'sims/fixtures/providers/grok-x.json',
    entitlement: { tier: 'paid', riskTier: 'read-only' },
  },
  {
    id: 'provider-apify',
    version: '1.0.0',
    summary: 'Bulk quantitative X/Twitter tweet collection via Apify',
    credentials: [{ secretId: 'secret:apify', envVars: ['APIFY_TOKEN'], required: true }],
    egress: ['net:api.apify.com'],
    governor: { requestsPerMinute: 15, dailyCallCap: 500 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (Apify governor)
    fixturePath: 'sims/fixtures/providers/apify.json',
    entitlement: { tier: 'paid', riskTier: 'read-only' },
  },
  {
    id: 'provider-aside',
    version: '1.0.0',
    summary: 'Read-only authenticated terminal/chart capture via human browser session (zero secrets, zero writes)',
    credentials: [],
    egress: ['browser:human-session'],
    governor: { requestsPerMinute: 10, dailyCallCap: 200 }, // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (Aside browser governor)
    fixturePath: 'sims/fixtures/providers/aside.json',
    entitlement: { tier: 'free', riskTier: 'read-only' },
    readOnlyOnly: true,
  },
] as const;

const EGRESS_DOMAIN_RE = /^net:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[0-9]{1,5})?$/u;
const SECRET_ID_RE = /^(?:cred|secret):[a-z0-9][a-z0-9._-]*$/u;
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]*$/u;

/** Validates a market provider plugin manifest fail-closed against MARKET-EVENT-GRAPH §4 invariants. */
export function validateMarketProviderManifest(manifest: MarketProviderPluginManifest): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!manifest.egress.length) errors.push(`${manifest.id}: egress allowlist must be non-empty`);
  for (const entry of manifest.egress) {
    if (entry.includes('*')) {
      errors.push(`${manifest.id}: wildcard egress forbidden (${entry})`);
    } else if (entry !== 'browser:human-session' && !EGRESS_DOMAIN_RE.test(entry)) {
      errors.push(`${manifest.id}: invalid egress entry (${entry})`);
    }
  }
  for (const cred of manifest.credentials) {
    if (!SECRET_ID_RE.test(cred.secretId)) {
      errors.push(`${manifest.id}: invalid secretId (${cred.secretId})`);
    }
    if (!cred.envVars.length || !cred.envVars.every((name) => ENV_NAME_RE.test(name))) {
      errors.push(`${manifest.id}: invalid envVars for ${cred.secretId}`);
    }
  }
  // Hard isolation: KIS VTS must NEVER reference real KIS credentials (`cred:kis.*`)
  if (manifest.id === 'provider-kis-vts') {
    for (const cred of manifest.credentials) {
      if (!cred.secretId.startsWith('cred:kis-vts.')) {
        errors.push(`provider-kis-vts: credential must use cred:kis-vts.* namespace (got ${cred.secretId})`);
      }
      if (cred.envVars.some((name) => !name.startsWith('KIS_VTS_'))) {
        errors.push(`provider-kis-vts: env var must use KIS_VTS_* prefix (${cred.envVars.join(',')})`);
      }
    }
  }
  // Aside must declare zero credentials and stay read-only
  if (manifest.id === 'provider-aside') {
    if (manifest.credentials.length > 0) errors.push('provider-aside: must declare 0 secrets');
    if (manifest.entitlement.riskTier !== 'read-only') errors.push('provider-aside: must be read-only');
  }
  if (manifest.governor.requestsPerMinute <= 0 || manifest.governor.dailyCallCap <= 0) {
    errors.push(`${manifest.id}: governor limits must be positive`);
  }
  if (!manifest.fixturePath.startsWith('sims/')) {
    errors.push(`${manifest.id}: fixturePath must live under sims/`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Resolves a provider's declared credentials in order `eln secret` -> declared `env`.
 * Never inspects undeclared env vars and NEVER emits raw values, lengths, or prefixes.
 */
export function resolveProviderActivation(
  manifest: MarketProviderPluginManifest,
  opts: {
    readonly secrets?: SecretProviderAdapter;
    readonly env?: Readonly<Record<string, string | undefined>>;
  } = {},
): ProviderActivationState {
  const env = opts.env ?? {};
  const credentials: CredentialSourceRecord[] = manifest.credentials.map((decl) => {
    if (opts.secrets?.hasSecret(decl.secretId)) {
      return { secretId: decl.secretId, resolved: true, source: 'secret' };
    }
    for (const envName of decl.envVars) {
      const val = env[envName];
      if (typeof val === 'string' && val.trim().length > 0) {
        return { secretId: decl.secretId, resolved: true, source: 'env', envVarUsed: envName };
      }
    }
    return { secretId: decl.secretId, resolved: false, source: 'missing' };
  });

  const missingRequired = manifest.credentials
    .map((decl, i) => ({ decl, rec: credentials[i]! }))
    .filter(({ decl, rec }) => decl.required && !rec.resolved);

  if (missingRequired.length > 0) {
    const first = missingRequired[0]!.decl;
    return {
      providerId: manifest.id,
      status: 'installed-inactive',
      credentials,
      guidance: `${manifest.id} 비활성 — eln secret set ${first.secretId} 또는 환경 변수 ${first.envVars[0]}으로 공급하면 켜집니다`,
    };
  }
  return {
    providerId: manifest.id,
    status: 'active',
    credentials,
    guidance: null,
  };
}

/** Per-provider rate & daily call budget governor (fail-closed). */
export class MarketProviderGovernor {
  private readonly history = new Map<string, number[]>();

  consume(
    manifest: MarketProviderPluginManifest,
    nowMs = Date.now(),
  ): { readonly allowed: true; readonly remainingMinute: number; readonly remainingDaily: number }
   | { readonly allowed: false; readonly reason: 'rate-limit' | 'daily-budget' } {
    const dayStartMs = nowMs - (nowMs % 86_400_000); // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (UTC day bucket)
    const minuteCutoff = nowMs - 60_000; // Source: 내부 문서 `MARKET-EVENT-GRAPH` §4 (1-minute window)
    const prior = (this.history.get(manifest.id) ?? []).filter((ts) => ts >= dayStartMs);
    const inMinute = prior.filter((ts) => ts > minuteCutoff);

    if (prior.length >= manifest.governor.dailyCallCap) {
      this.history.set(manifest.id, prior);
      return { allowed: false, reason: 'daily-budget' };
    }
    if (inMinute.length >= manifest.governor.requestsPerMinute) {
      this.history.set(manifest.id, prior);
      return { allowed: false, reason: 'rate-limit' };
    }
    const next = [...prior, nowMs];
    this.history.set(manifest.id, next);
    return {
      allowed: true,
      remainingMinute: manifest.governor.requestsPerMinute - (inMinute.length + 1),
      remainingDaily: manifest.governor.dailyCallCap - next.length,
    };
  }
}

export function getMarketProviderPlugin(id: MarketProviderId): MarketProviderPluginManifest {
  const found = MARKET_PROVIDER_PLUGINS.find((p) => p.id === id);
  if (!found) throw new Error(`unknown market provider plugin: ${id}`);
  return found;
}
