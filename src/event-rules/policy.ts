import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';

export const EVENT_RULE_GRAPH = 'event-rule-run';

const KEYS = ['body_bytes', 'per_minute', 'same_ms', 'late_minutes', 'ask_minutes', 'keep_days', 'rules_max', 'fields_max', 'field_chars', 'tell_max', 'tell_chars', 'look_ms'] as const;
export type EventRulePolicy = Readonly<Record<(typeof KEYS)[number], number>>;

export function parseEventRulePolicy(text: string): EventRulePolicy {
  const read = parse(text) as Record<string, unknown> | null;
  if (read?.version !== 1) throw new Error('event-rules policy: version must be 1');
  for (const key of KEYS) if (!Number.isSafeInteger(read[key]) || (read[key] as number) < 1) throw new Error(`event-rules policy: ${key} must be a whole number above 0`);
  return Object.fromEntries(KEYS.map((key) => [key, read[key]])) as unknown as EventRulePolicy;
}
/** The same deadline used to end an unanswered rule question; invalid times remain unknown. */
export function eventQuestionDeadline(since: string, askMinutes: number): number | undefined {
  const start = Date.parse(since);
  if (!Number.isFinite(start) || !Number.isSafeInteger(askMinutes) || askMinutes < 1) return undefined;
  const end = start + askMinutes * 60_000; // not-policy: milliseconds per minute
  return Number.isFinite(end) && Number.isFinite(new Date(end).getTime()) ? end : undefined;
}

let cached: EventRulePolicy | undefined;
export const eventRulePolicy = (): EventRulePolicy => cached ??= parseEventRulePolicy(readFileSync(join(defaultGraphsDir(), 'policies', 'event-rules.yaml'), 'utf8'));
export const eventRuleGraph = (): string => join(defaultGraphsDir(), 'event-rules', 'run.yaml');
