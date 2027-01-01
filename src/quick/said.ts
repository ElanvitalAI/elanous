import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export interface SaidWord { readonly heard: string; readonly meant: string }
export interface SaidPolicy { readonly fillers: Readonly<Record<string, readonly string[]>> }

/** Load the deliberately short, language-specific list of hesitation sounds. */
export function readSaidPolicy(path: string): SaidPolicy {
  const value: unknown = parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || !('fillers' in value)) throw new Error('invalid said policy');
  const fillers = value.fillers;
  if (!fillers || typeof fillers !== 'object' || Array.isArray(fillers) || Object.values(fillers).some(
    list => !Array.isArray(list) || list.some(word => typeof word !== 'string' || !word.trim()),
  )) throw new Error('invalid said policy');
  return value as SaidPolicy;
}

const escape = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Unicode letters, marks and numbers belong to a word; JS's \b does not handle Korean.
const wordChar = '[\\p{L}\\p{M}\\p{N}_]';

/** Apply only supplied spellings and listed fillers. Never use generated text or match inside a word. */
export function cleanSaid(text: string, words: readonly SaidWord[], policy: SaidPolicy): string {
  const replacements = new Map<string, string>();
  for (const { heard, meant } of words) if (heard.trim() && meant.trim()) replacements.set(heard, meant);
  for (const list of Object.values(policy.fillers)) for (const filler of list) if (!replacements.has(filler)) replacements.set(filler, '');
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length);
  if (!keys.length) return text;
  const pattern = new RegExp(`(?<!${wordChar})(${keys.map(escape).join('|')})(?!${wordChar})( ?)`, 'gu');
  return text.replace(pattern, (_match, word: string, space: string) => {
    const replacement = replacements.get(word)!;
    return replacement ? replacement + space : '';
  }).trim();
}
