import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface ChatAutoCompactPolicy {
  readonly preserveFirstN: number;
  readonly preserveLastN: number;
  readonly triggerRatio: number;
}

export const chatAutoCompactPolicyPath = (root = resolve(import.meta.dir, '../..')): string =>
  join(root, 'graphs', 'policies', 'chat-auto-compact.yaml');

export function parseChatAutoCompactPolicy(text: string): ChatAutoCompactPolicy {
  const raw: unknown = parse(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('chat-auto-compact policy: expected mapping');
  const fields = raw as Record<string, unknown>;
  const keys = ['version', 'preserveFirstN', 'preserveLastN', 'triggerRatio'];
  if (Object.keys(fields).length !== keys.length || keys.some(key => !Object.hasOwn(fields, key))) {
    throw new Error('chat-auto-compact policy: missing or unknown keys');
  }
  if (fields.version !== 1) throw new Error('chat-auto-compact policy: version must be 1');
  const numberInRange = (key: string, min: number, max: number): number => {
    const value = fields[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      throw new Error(`chat-auto-compact policy: ${key} must be a finite number in [${min}, ${max}]`);
    }
    return value;
  };
  const count = (key: string): number => {
    const value = numberInRange(key, 0, 100);
    if (!Number.isInteger(value)) throw new Error(`chat-auto-compact policy: ${key} must be an integer`);
    return value;
  };
  return {
    preserveFirstN: count('preserveFirstN'),
    preserveLastN: count('preserveLastN'),
    triggerRatio: numberInRange('triggerRatio', 0.5, 0.99),
  };
}

export function loadChatAutoCompactPolicy(path = chatAutoCompactPolicyPath()): ChatAutoCompactPolicy {
  return parseChatAutoCompactPolicy(readFileSync(path, 'utf8'));
}
