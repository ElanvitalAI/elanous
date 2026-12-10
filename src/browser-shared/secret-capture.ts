// BROWSER-SECRET-CAPTURE (0.4.11 P1) — pure key-shape detection & provider inference rules for «Save to Vault».
// No Electron, no vault backend, no logging: input text never appears in returned offers or errors.

export type SecretCaptureSource = 'selection' | 'password' | 'input' | (string & {});

export interface SecretCaptureInput {
  readonly host: string;
  readonly text: string;
  readonly source?: SecretCaptureSource;
  readonly isPasswordField?: boolean;
}

export interface SecretCaptureRule {
  readonly presetId: string;
  readonly hosts: readonly string[];
  readonly prefixes: readonly string[];
  readonly minLength: number;
  readonly charset: RegExp | string;
  readonly confidence?: number;
}

export type SecretCaptureProviderShape = Omit<SecretCaptureRule, 'minLength'>;

export interface SecretCaptureOffer {
  readonly presetId: string;
  readonly confidence: number;
}

const DEFAULT_MATCH_CONFIDENCE = 1; // 출처: exact host + prefix + minLength + charset rule match

/** Single-place provider key shapes keyed by catalog provider id; minLength limits are caller-injected. */
export const SECRET_CAPTURE_PROVIDER_SHAPES: readonly SecretCaptureProviderShape[] = Object.freeze([
  {
    presetId: 'openai',
    hosts: ['platform.openai.com', 'openai.com', 'api.openai.com'],
    prefixes: ['sk-proj-', 'sk-svcacct-', 'sk-'],
    charset: /^[A-Za-z0-9_-]+$/,
    confidence: DEFAULT_MATCH_CONFIDENCE,
  },
  {
    presetId: 'anthropic',
    hosts: ['console.anthropic.com', 'anthropic.com', 'api.anthropic.com'],
    prefixes: ['sk-ant-'],
    charset: /^[A-Za-z0-9_-]+$/,
    confidence: DEFAULT_MATCH_CONFIDENCE,
  },
  {
    presetId: 'openrouter',
    hosts: ['openrouter.ai'],
    prefixes: ['sk-or-v1-', 'sk-or-'],
    charset: /^[A-Za-z0-9_-]+$/,
    confidence: DEFAULT_MATCH_CONFIDENCE,
  },
  {
    presetId: 'github',
    hosts: ['github.com'],
    prefixes: ['ghp_', 'github_pat_', 'gho_', 'ghu_', 'ghs_', 'ghr_'],
    charset: /^[A-Za-z0-9_]+$/,
    confidence: DEFAULT_MATCH_CONFIDENCE,
  },
]);

/** Builds capture rules by combining provider shapes with caller-injected per-preset minLength limits. */
export function buildSecretCaptureRules(
  minLengthByPreset: Readonly<Record<string, number>>,
  shapes: readonly SecretCaptureProviderShape[] = SECRET_CAPTURE_PROVIDER_SHAPES,
): readonly SecretCaptureRule[] {
  if (!minLengthByPreset || typeof minLengthByPreset !== 'object') return [];
  const rules: SecretCaptureRule[] = [];
  for (const shape of shapes) {
    const minLength = minLengthByPreset[shape.presetId];
    if (typeof minLength !== 'number' || !Number.isFinite(minLength) || minLength <= 0) continue;
    rules.push({
      ...shape,
      minLength,
    });
  }
  return rules;
}

function normalizeHost(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return '';
  const colonIdx = trimmed.indexOf(':');
  return colonIdx === -1 ? trimmed : trimmed.slice(0, colonIdx);
}

function hostMatches(host: string, allowedHosts: readonly string[]): boolean {
  for (const candidate of allowedHosts) {
    const norm = candidate.trim().toLowerCase();
    if (!norm) continue;
    if (host === norm || host.endsWith(`.${norm}`)) return true;
  }
  return false;
}

function charsetMatches(text: string, charset: RegExp | string): boolean {
  if (typeof charset !== 'string' && !(charset instanceof RegExp)) return false;
  const source = charset instanceof RegExp ? charset.source : charset;
  const flags = charset instanceof RegExp ? charset.flags.replace(/[gym]/g, '') : '';
  return new RegExp(`^(?:${source})$`, flags).test(text);
}

/**
 * Pure key-shape detector: returns `{ presetId, confidence }` when `(host, text)` matches a rule
 * and is not from a password field or whitespace-bearing prose; otherwise returns `null`.
 * Never echoes `input.text` in any return value or thrown error.
 */
export function captureOffer(
  input: SecretCaptureInput,
  rules: readonly SecretCaptureRule[],
): SecretCaptureOffer | null {
  try {
    if (!input || typeof input.host !== 'string' || typeof input.text !== 'string') return null;
    if (input.isPasswordField === true || input.source === 'password') return null;
    if (!Array.isArray(rules) || rules.length === 0) return null;

    const text = input.text;
    if (text.length === 0 || /\s/.test(text)) return null;

    const host = normalizeHost(input.host);
    if (!host) return null;

    for (const rule of rules) {
      if (!rule || typeof rule.presetId !== 'string' || !rule.presetId) continue;
      if (typeof rule.minLength !== 'number' || !Number.isFinite(rule.minLength) || rule.minLength <= 0) continue;
      if (!Array.isArray(rule.hosts) || !hostMatches(host, rule.hosts)) continue;
      if (text.length < rule.minLength) continue;
      if (!Array.isArray(rule.prefixes) || !rule.prefixes.some((prefix: string) => typeof prefix === 'string' && prefix.length > 0 && text.startsWith(prefix))) continue;
      if (!charsetMatches(text, rule.charset)) continue;
      return {
        presetId: rule.presetId,
        confidence:
          typeof rule.confidence === 'number' && Number.isFinite(rule.confidence)
            ? rule.confidence
            : DEFAULT_MATCH_CONFIDENCE,
      };
    }
    return null;
  } catch {
    return null;
  }
}
