import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { ChatAutoCompactConfig } from './chat.js';

export type AutoCompactPolicy = Readonly<Omit<ChatAutoCompactConfig, 'summarizerModel'>>;

const policyPath = join(dirname(fileURLToPath(import.meta.url)), '../../graphs/policies/auto-compact.yaml');

function booleanField(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Auto-compact policy: auto_compact.${field} must be a boolean`);
  }
  return value;
}

function numberField(value: unknown, field: string, min: number, max: number, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max
    || (integer && !Number.isSafeInteger(value))) {
    const kind = integer ? 'an integer' : 'a number';
    throw new Error(`Auto-compact policy: auto_compact.${field} must be ${kind} between ${min} and ${max}`);
  }
  return value;
}

/** Read the versioned auto-compact defaults. Missing or malformed packs throw. */
export function loadAutoCompactPolicy(path = policyPath): AutoCompactPolicy {
  const pack = parse(readFileSync(path, 'utf8')) as { version?: unknown; auto_compact?: unknown } | null;
  if (pack?.version !== 1) throw new Error('Auto-compact policy: version must be 1');

  const body = pack.auto_compact;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('Auto-compact policy: auto_compact must be a mapping');
  }

  const fields = body as Record<string, unknown>;
  return {
    enabled: booleanField(fields.enabled, 'enabled'),
    triggerRatio: numberField(fields.trigger_ratio, 'trigger_ratio', 0.5, 0.99),
    preserveLastN: numberField(fields.preserve_last_n, 'preserve_last_n', 0, 100, true),
    preserveFirstN: numberField(fields.preserve_first_n, 'preserve_first_n', 0, 100, true),
    partial: booleanField(fields.partial, 'partial'),
    workingBudgetTokens: numberField(fields.working_budget_tokens, 'working_budget_tokens', 1, Number.MAX_SAFE_INTEGER, true),
  };
}
