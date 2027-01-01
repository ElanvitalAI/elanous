// PROVIDER-KEY-MISMATCH — a key goes only to the company that issued it. Leaf module: no imports, never logs a key.
/** The company that issued a key, read from its public format. `undefined` = the format names no one (custom gateways, fixtures). */
export function keyIssuer(key: string | undefined): 'anthropic' | 'openrouter' | 'grok' | 'gemini' | 'openai' | undefined {
  const value = key?.trim() ?? '';
  if (value.startsWith('sk-ant')) return 'anthropic';
  if (value.startsWith('sk-or-')) return 'openrouter';
  if (value.startsWith('xai-')) return 'grok';
  if (value.startsWith('AIza') || value.startsWith('AQ.')) return 'gemini';
  return value.startsWith('sk-') ? 'openai' : undefined;
}

const ISSUER_BOUND_PROVIDERS: ReadonlySet<string> = new Set(['anthropic', 'openrouter', 'grok', 'gemini', 'openai']);

/** The issuer of a key that must not be sent to `provider`'s own endpoint, or `undefined` when the key may go. */
export function foreignKeyIssuer(provider: string, key: string | undefined): string | undefined {
  const issuer = keyIssuer(key);
  return issuer && issuer !== provider && ISSUER_BOUND_PROVIDERS.has(provider) ? issuer : undefined;
}
