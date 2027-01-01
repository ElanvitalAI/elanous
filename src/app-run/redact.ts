const SECRET_PATTERNS = [
  /-----BEGIN (?:[A-Z0-9_-]+ )?PRIVATE KEY(?: BLOCK)?-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}={0,2}/i,
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|xai-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}|AIza[A-Za-z0-9_-]{35}|AQ\.[A-Za-z0-9_-]{20,})\b/,
  /\b(?:api[_-]?key|secret[_-]?key|access[_-]?key|token)\s*[=:]\s*["']?[A-Za-z0-9_./+~-]{20,}={0,2}/i,
];

/** Shared source-content guard for snapshots and outbound Git history scans. */
export function containsSecret(text: string): boolean {
  const candidates = [text, text.replace(/(?:%[0-9a-f]{2})+/gi, (value) => {
    try { return decodeURIComponent(value); } catch { return value; }
  })];
  if (candidates.some((candidate) => SECRET_PATTERNS.some((pattern) => pattern.test(candidate)))) return true;
  for (const encoded of text.match(/[A-Za-z0-9+/]{24,}={0,2}/g) ?? []) {
    const stride = 16_384;
    const overlap = 512;
    for (let start = 0; start < encoded.length; start += stride - overlap) {
      const alignedStart = start - (start % 4);
      let end = Math.min(encoded.length, start + stride);
      end -= (end - alignedStart) % 4;
      const decoded = Buffer.from(encoded.slice(alignedStart, Math.max(alignedStart + 4, end)), 'base64').toString('latin1');
      if (SECRET_PATTERNS.some((pattern) => pattern.test(decoded))) return true;
      if (end >= encoded.length) break;
    }
  }
  return false;
}


/** Mask values before text leaves the app boundary. Call with complete output, not individual chunks. */
export function safeText(text: string, knownValues: readonly string[] = []): string {
  const values = [...new Set(knownValues.filter(value => value.length > 0))].sort((a, b) => b.length - a.length);
  const escaped = values.map(value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  let masked = escaped.length === 0 ? text : text.replace(new RegExp(escaped.join('|'), 'g'), value => `[redacted · ${value.length} characters]`);
  // A private-key header alone is not the whole key: redact the entire text.
  if (SECRET_PATTERNS[0]!.test(masked)) return `[redacted · ${text.length} characters]`;
  for (const pattern of SECRET_PATTERNS.slice(1)) {
    masked = masked.replace(new RegExp(pattern.source, pattern.flags + 'g'), value => `[redacted · ${value.length} characters]`);
  }
  // Encoded secrets may not have a safely identifiable span in the original text.
  return containsSecret(masked) ? `[redacted · ${text.length} characters]` : masked;
}

/** Reject source text before it can be sent to a remote store. */
export function refuseIfSecret(path: string, text: string): void {
  if (containsSecret(text)) throw new Error(`source contains a secret-shaped value: ${path}`);
}

/** Settings that leave the app: vault values are masked, a key-shaped value is refused. */
export function settingsText(text: string, knownValues: readonly string[] = []): string {
  refuseIfSecret('settings', text);
  return safeText(text, knownValues);
}

/** A prepared «fix this» chat message: the same mask, never the raw vault value. */
export function repairMessage(text: string, knownValues: readonly string[] = []): string {
  return safeText(text, knownValues);
}
