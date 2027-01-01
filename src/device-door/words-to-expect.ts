import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MakeDoorRule } from './door-rules.js';

/** Explicitly host-authored context only, never data collected from devices or work. */
function hostContext(root: string | undefined): { facts: string[]; screens: string[] } {
  const empty = { facts: [], screens: [] };
  if (!root) return empty;
  let fd: number;
  try { fd = openSync(join(root, 'device-door', 'expected-words.json'), 'r'); } catch { return empty; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 16_384 || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) return empty; // not-policy: small private host-authored configuration
    const data: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return empty;
    const record = data as Record<string, unknown>;
    const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    return { facts: strings(record.facts), screens: strings(record.screens) };
  } catch { return empty; } finally { closeSync(fd); }
}

/** Only host-controlled text belongs here; never feed this function a guest sentence. */
export function wordsToExpect(invite: readonly string[], houseFacts: readonly string[], screenNames: readonly string[]): string[] {
  const words: string[] = [], seen = new Set<string>();
  for (const text of [...invite, ...houseFacts, ...screenNames]) {
    for (const word of text.normalize('NFC').match(/\p{L}[\p{L}\p{M}]*/gu) ?? []) {
      const key = word.toLocaleLowerCase('und');
      if (seen.has(key)) continue;
      seen.add(key); words.push(word);
      if (words.length === 60) return words; // not-policy: maximum hints per welcome
    }
  }
  return words;
}

export const expectedWords: MakeDoorRule = ({ sources, root }) => ({
  welcome: () => {
    const invite = sources.invite?.();
    if (!invite) return undefined;
    const context = hostContext(root);
    return { contextualStrings: wordsToExpect(invite, context.facts, context.screens) };
  },
});
