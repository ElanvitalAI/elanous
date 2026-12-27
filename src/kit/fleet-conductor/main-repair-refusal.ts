// A narrow pre-shipment safety stop for a main repair that replaces the same
// negative assertion with its positive form. This is not a landing hold: HQ
// must still add the reader-facing hold and PR explanation at takeover.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../ops-values/reader.js';

const policy = join(policiesDir(), 'land-train.yaml');

/** The landing train's own sensitive-place rule, not a second vocabulary. */
export function refusalPlace(text: string): boolean {
  const p = parse(readFileSync(policy, 'utf8')) as { system_lands?: { reviewed?: { keeps?: unknown } } };
  const rule = p.system_lands?.reviewed?.keeps;
  if (typeof rule !== 'string' || !rule) throw Error('landing sensitivity rule unreadable');
  return new RegExp(rule, 'iu').test(text);
}

/** Only the exact same assertion with `.not` removed is recognized here. */
export function reversedRefusal(file: string, removed: readonly string[], added: readonly string[], result: string): string | null {
  if (!/(?:\.test\.|\.spec\.|(?:^|\/)test\/|^src\/ux-sim\/)/i.test(file)) return null;
  for (const old of removed) {
    if (!/\.not\.(?:toContain|toHaveProperty)\s*\(/.test(old)) continue;
    const positive = old.replace(/\.not\.(?=(?:toContain|toHaveProperty)\s*\()/, '.');
    // An unchanged or moved negative assertion still protects the subject.
    if (result.split('\n').some(line => line.trim() === old.trim())) continue;
    const next = added.find(line => line.trim() === positive.trim());
    if (next && refusalPlace(`${file}\n${old}\n${next}`)) return `${file}: ${old.trim()} → ${next.trim()}`;
  }
  return null;
}
