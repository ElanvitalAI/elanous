// MEMBER-BYOK-KEYS (내부 문서 `ENTERPRISE-SPACE` D8 · §3j · §7):
// 1. Live provider key verification (1 upstream call on registration — never stores unverified keys).
// 2. Member-scoped server AI proxy (calls upstream with ONLY the authenticated member's decrypted key).
// 3. Zero-leak secret redaction for responses/logs + static bundle scanner (0 keys in app bundles).
import { randomUUID } from 'node:crypto';
import { readMemberByokPolicy } from './member-byok-policy.js';
import type { ByokKeySecret, ByokProvider, MemberByokStore } from './member-byok-store.js';

export type ByokFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ByokProxyOptions {
  readonly fetch?: ByokFetch;
  /** Override upstream origins only in synthetic tests; production uses fixed HTTPS provider origins. */
  readonly providerOrigins?: Partial<Record<ByokProvider, string>>;
  readonly timeoutMs?: number;
  readonly now?: () => Date;
  readonly newRequestId?: () => string;
}

export interface VerifyByokResult {
  readonly ok: boolean;
  readonly status: number;
  readonly reason?: string;
}

export interface ProxyAiInput {
  readonly memberId: string;
  readonly provider: ByokProvider;
  readonly path: string;
  readonly method?: 'GET' | 'POST';
  readonly body?: unknown;
}

export interface ProxyAiResult {
  readonly ok: boolean;
  readonly status: number;
  readonly provider: ByokProvider;
  readonly requestId: string;
  readonly keyLast4?: string;
  readonly data?: unknown;
  readonly error?: string;
  readonly guidance?: string;
}

const DEFAULT_PROVIDER_ORIGINS: Readonly<Record<ByokProvider, string>> = {
  higgsfield: 'https://api.higgsfield.ai',
  openai: 'https://api.openai.com',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com',
  xai: 'https://api.x.ai',
  openrouter: 'https://openrouter.ai',
};

const VERIFY_PATHS: Readonly<Record<ByokProvider, string>> = {
  higgsfield: '/v1/account',
  openai: '/v1/models',
  anthropic: '/v1/models',
  gemini: '/v1beta/models',
  xai: '/v1/models',
  openrouter: '/api/v1/auth/key',
};

const ALLOWED_PROXY_PATH_RE = /^\/(?:v1|v1beta|api\/v1)\/[A-Za-z0-9._/-]{1,200}$/;

function buildProviderAuthHeaders(provider: ByokProvider, secret: ByokKeySecret): Record<string, string> {
  if (provider === 'higgsfield') {
    const token = secret.keyId ? `${secret.keyId}:${secret.apiKey}` : secret.apiKey;
    return { Authorization: `Key ${token}` };
  }
  if (provider === 'anthropic') {
    return { 'x-api-key': secret.apiKey, 'anthropic-version': '2023-06-01' };
  }
  if (provider === 'gemini') {
    return { 'x-goog-api-key': secret.apiKey };
  }
  return { Authorization: `Bearer ${secret.apiKey}` };
}

function resolveOrigin(provider: ByokProvider, overrides?: Partial<Record<ByokProvider, string>>): string {
  const candidate = overrides?.[provider] ?? DEFAULT_PROVIDER_ORIGINS[provider];
  const parsed = new URL(candidate);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('BYOK_INVALID_ORIGIN');
  }
  return parsed.origin;
}

/** Fail-closed relative path check preventing SSRF, host smuggling, and directory traversal. */
export function isSafeProxyPath(path: unknown): path is string {
  if (typeof path !== 'string') return false;
  if (!ALLOWED_PROXY_PATH_RE.test(path)) return false;
  if (path.includes('..') || path.includes('//') || path.includes('@') || path.includes('\\')) return false;
  return true;
}

/** Strip every secret value (and dual keyId:apiKey form) from any text before returning or logging. */
export function redactByokSecrets(text: string, secret?: ByokKeySecret): string {
  let out = text;
  if (secret) {
    const needles = [
      ...(secret.keyId ? [`${secret.keyId}:${secret.apiKey}`, secret.keyId] : []),
      secret.apiKey,
    ].filter((needle) => needle.length >= 4);
    for (const needle of needles) {
      out = out.split(needle).join('[REDACTED]');
    }
  }
  return out;
}

function redactUnknown(value: unknown, secret: ByokKeySecret): unknown {
  if (typeof value === 'string') return redactByokSecrets(value, secret);
  if (Array.isArray(value)) return value.map((item) => redactUnknown(item, secret));
  if (value && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      clean[k] = redactUnknown(v, secret);
    }
    return clean;
  }
  return value;
}

/** Verify a member's provider API key with one lightweight upstream call before storing it. */
export async function verifyMemberByokKey(
  provider: ByokProvider,
  secret: ByokKeySecret,
  options: ByokProxyOptions = {},
): Promise<VerifyByokResult> {
  const fetcher = options.fetch ?? globalThis.fetch;
  const origin = resolveOrigin(provider, options.providerOrigins);
  const url = `${origin}${VERIFY_PATHS[provider]}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? readMemberByokPolicy().proxyTimeoutMs);
  try {
    const response = await fetcher(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        ...buildProviderAuthHeaders(provider, secret),
      },
      signal: controller.signal,
    });
    if (response.ok) return { ok: true, status: response.status };
    return { ok: false, status: response.status, reason: 'provider-verification-rejected' };
  } catch {
    return { ok: false, status: 502, reason: 'provider-verification-unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Proxy an AI service request on behalf of the authenticated `memberId` using ONLY that member's encrypted BYOK key.
 * Apps never see the key; missing keys return 403 with profile setup guidance.
 */
export async function proxyMemberAiRequest(
  store: MemberByokStore,
  input: ProxyAiInput,
  options: ByokProxyOptions = {},
): Promise<ProxyAiResult> {
  const requestId = options.newRequestId?.() ?? randomUUID();
  if (!isSafeProxyPath(input.path)) {
    store.recordProxyCall(input.memberId, input.provider, 'denied', requestId);
    return {
      ok: false,
      status: 400,
      provider: input.provider,
      requestId,
      error: 'invalid-proxy-path',
    };
  }

  const resolved = store.resolveForProxy(input.memberId, input.provider);
  if (!resolved) {
    store.recordProxyCall(input.memberId, input.provider, 'denied', requestId);
    return {
      ok: false,
      status: 403,
      provider: input.provider,
      requestId,
      error: 'byok-key-not-registered',
      guidance: 'Register your provider API key in your profile settings to run this app.',
    };
  }

  const fetcher = options.fetch ?? globalThis.fetch;
  const origin = resolveOrigin(input.provider, options.providerOrigins);
  const url = `${origin}${input.path}`;
  const method = input.method ?? 'POST';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? readMemberByokPolicy().proxyTimeoutMs);

  try {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...buildProviderAuthHeaders(input.provider, resolved.secret),
    };
    const init: RequestInit = {
      method,
      headers,
      signal: controller.signal,
    };
    if (method === 'POST' && input.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(input.body);
    }
    const response = await fetcher(url, init);
    const contentType = response.headers.get('content-type') ?? '';
    let parsed: unknown;
    if (contentType.includes('application/json')) {
      try {
        parsed = redactUnknown(await response.json(), resolved.secret);
      } catch {
        parsed = undefined;
      }
    } else {
      const rawText = await response.text();
      parsed = rawText ? { text: redactByokSecrets(rawText, resolved.secret) } : undefined;
    }

    if (!response.ok) {
      store.recordProxyCall(input.memberId, input.provider, 'upstream-error', requestId);
      return {
        ok: false,
        status: response.status,
        provider: input.provider,
        requestId,
        keyLast4: resolved.last4,
        error: `upstream-http-${response.status}`,
        ...(parsed !== undefined ? { data: parsed } : {}),
      };
    }

    store.recordProxyCall(input.memberId, input.provider, 'ok', requestId);
    return {
      ok: true,
      status: response.status,
      provider: input.provider,
      requestId,
      keyLast4: resolved.last4,
      ...(parsed !== undefined ? { data: parsed } : {}),
    };
  } catch {
    store.recordProxyCall(input.memberId, input.provider, 'upstream-error', requestId);
    return {
      ok: false,
      status: 502,
      provider: input.provider,
      requestId,
      keyLast4: resolved.last4,
      error: 'upstream-unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}

const EMBEDDED_KEY_PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: 'openai-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/ },
  { name: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'openrouter-key', re: /\bsk-or-v1-[A-Za-z0-9]{20,}\b/ },
  { name: 'xai-key', re: /\bxai-[A-Za-z0-9]{20,}\b/ },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'higgsfield-key-header', re: /\bAuthorization\s*:\s*['"]?Key\s+[A-Za-z0-9_-]{6,}:[A-Za-z0-9_-]{6,}/i },
];

/** Static bundle scanner enforcing ENTERPRISE-SPACE.md D8/§7: zero provider keys in any app bundle. */
export function scanBundleForByokKeys(
  files: Readonly<Record<string, string>>,
  knownSecrets: readonly string[] = [],
): Array<{ readonly file: string; readonly finding: string }> {
  const findings: Array<{ readonly file: string; readonly finding: string }> = [];
  for (const [file, content] of Object.entries(files)) {
    for (const pattern of EMBEDDED_KEY_PATTERNS) {
      if (pattern.re.test(content)) {
        findings.push({ file, finding: pattern.name });
      }
    }
    for (const secret of knownSecrets) {
      if (secret.length >= 6 && content.includes(secret)) {
        findings.push({ file, finding: 'known-member-secret-leak' });
      }
    }
  }
  return findings;
}
