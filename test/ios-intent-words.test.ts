import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '../apps/ios/ElanousiOS');
/** App Store Connect refuses the whole build (90626) when the sentence of a command names one of these. */
const REFUSED = /iphone/iu;

export function refusedSentences(source: string): string[] {
  return [...source.matchAll(/IntentDescription\(\s*"([^"]*)"/gu)].map((m) => m[1]!).filter((s) => REFUSED.test(s));
}

describe('sentences of the phone commands', () => {
  const files = (readdirSync(ROOT, { recursive: true }) as string[]).filter((f) => f.endsWith('.swift'));
  const sources = files.map((f) => readFileSync(join(ROOT, f), 'utf8')).filter((s) => s.includes('IntentDescription('));

  test('no sentence is one that Apple refuses', () => {
    expect(sources).not.toEqual([]);
    expect(sources.flatMap(refusedSentences)).toEqual([]);
  });

  test('a refused sentence is seen', () => {
    expect(refusedSentences('IntentDescription("Records with the iPhone.")')).toHaveLength(1);
  });
});
