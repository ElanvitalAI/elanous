import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runtimeRoot } from '../../instance/cli-bin.js';
import { bareSentence } from './view.js';

export interface TeamRunPolicy {
  readonly stop: { readonly waitMs: number; readonly lookEveryMs: number; readonly sentences: ReadonlySet<string> };
  readonly line: { readonly showAfterMs: number; readonly quietAfterMs: number };
  readonly lines: { readonly textMax: number; readonly nameMax: number };
}

let kept: TeamRunPolicy | undefined;
export function teamRunPolicy(): TeamRunPolicy {
  if (kept) return kept;
  const doc = parse(readFileSync(join(runtimeRoot(), 'graphs', 'policies', 'team-run.yaml'), 'utf8')) as { stop?: Record<string, unknown>; line?: Record<string, unknown>; lines?: Record<string, unknown> };
  const whole = (group: 'stop' | 'line' | 'lines', key: string): number => {
    const value = doc[group]?.[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`team-run.yaml: ${group}.${key} must be a whole number above 0`);
    return value;
  };
  const sentences = doc.stop?.sentences;
  if (!Array.isArray(sentences) || !sentences.length || sentences.some((one) => typeof one !== 'string' || !one)) throw new Error('team-run.yaml: stop.sentences must be a list of words');
  kept = { stop: { waitMs: whole('stop', 'wait_ms'), lookEveryMs: whole('stop', 'look_every_ms'), sentences: new Set(sentences as string[]) },
    line: { showAfterMs: whole('line', 'show_after_ms'), quietAfterMs: whole('line', 'quiet_after_ms') },
    lines: { textMax: whole('lines', 'text_max'), nameMax: whole('lines', 'name_max') } };
  return kept;
}

/** The whole sentence says stop: «멈춰!», «Stop it.» A longer sentence with the word in it does not. */
export const saysStopTeam = (sentence: string): boolean =>
  teamRunPolicy().stop.sentences.has(bareSentence(sentence));
