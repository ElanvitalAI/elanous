// ONE-DOOR-FOR-NOTICES — graphs/policies/notices.yaml: every kind of notice, its level and words, and how the road is chosen.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultGraphsDir } from '../self-implement/graph-templates.js';
import type { PushPayload } from '../web-push/sender.js';

type Said = readonly [title: string, line: string];
export interface NoticeKind { readonly level: 'now' | 'soon'; readonly waits: boolean; /** false = it never rings a phone; the computer and the list have it. */ readonly phone?: boolean;
  /** Eligible for the trusted decision-ledger urgency check, never an urgency mark by itself. */ readonly urgent?: true;
  /** true = its line stands in the phone's app until it was opened, answered or put away. */ readonly line?: true;
  /** true = one notice of its own per question, also after the night, and the quiet hours of the phone hold whoever sits at a computer. */ readonly alone?: true;
  /** A second happening of the same tag inside this many ms counts in the list and does not ring the phone again. */ readonly period_ms?: number; readonly ko: Said; readonly en: Said }
export interface QuietHours { readonly on: boolean; readonly from: string; readonly to: string }
export interface NoticePolicy {
  readonly kinds: Readonly<Record<string, NoticeKind>>;
  readonly answer_in_list: readonly string[];
  readonly urgent_question: { readonly categories: readonly string[]; readonly window_ms: number };
  readonly looking: { readonly beat_ms: number; readonly stays_ms: number; readonly hands_off_ms: number };
  readonly road: { readonly settle_ms: number; readonly gone_ms: number; readonly claim_ms: number; readonly follow_ms: number; readonly again_ms: number; readonly again_for_ms: number; readonly tick_ms: number };
  readonly limits: { readonly soon_per_hour: number; readonly name_chars: number; readonly keep_ms: number; readonly list_max: number };
  readonly quiet: QuietHours;
  readonly page: { readonly lines_max: number };
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isQuietHours = (value: unknown): value is QuietHours => {
  const q = value as QuietHours | null;
  return !!q && typeof q === 'object' && typeof q.on === 'boolean' && CLOCK.test(String(q.from)) && CLOCK.test(String(q.to));
};

const NUMBERS = { looking: ['beat_ms', 'stays_ms', 'hands_off_ms'], road: ['settle_ms', 'gone_ms', 'claim_ms', 'follow_ms', 'again_ms', 'again_for_ms', 'tick_ms'], limits: ['soon_per_hour', 'name_chars', 'keep_ms', 'list_max'], page: ['lines_max'] } as const;

export function parseNoticePolicy(text: string): NoticePolicy {
  const policy = parse(text) as NoticePolicy & { version?: unknown };
  const said = (value: unknown): boolean => Array.isArray(value) && value.length === 2 && value.every(line => typeof line === 'string' && line.length > 0);
  if (policy?.version !== 1) throw new Error('notices policy: version must be 1');
  for (const [id, kind] of Object.entries(policy.kinds ?? {})) {
    if (!said(kind?.ko) || !said(kind?.en)) throw new Error(`notices policy: kind ${id} needs a title and a line in ko and en`);
    if ((kind.level !== 'now' && kind.level !== 'soon') || typeof kind.waits !== 'boolean' || (kind.phone !== undefined && (typeof kind.phone !== 'boolean' || kind.waits)) || (kind.line !== undefined && kind.line !== true) || (kind.alone !== undefined && (kind.alone !== true || !kind.waits)) || (kind.urgent !== undefined && (kind.urgent !== true || !kind.waits)) || (kind.period_ms !== undefined && (!Number.isSafeInteger(kind.period_ms) || kind.period_ms < 1))) throw new Error(`notices policy: kind ${id} needs a level (now · soon) and waits`);
  }
  for (const [group, keys] of Object.entries(NUMBERS)) for (const key of keys) {
    const value = (policy[group as keyof typeof NUMBERS] as Record<string, unknown> | undefined)?.[key];
    if (!Number.isSafeInteger(value) || (value as number) < 1) throw new Error(`notices policy: ${group}.${key} must be above 0`);
  }
  if (policy.looking.stays_ms <= policy.looking.beat_ms) throw new Error('notices policy: looking.stays_ms must be longer than beat_ms');
  if (!isQuietHours(policy.quiet) || !Array.isArray(policy.answer_in_list)) throw new Error('notices policy: quiet or answer_in_list is not valid');
  const urgent = policy.urgent_question;
  if (!urgent || !Array.isArray(urgent.categories) || urgent.categories.length === 0 || !urgent.categories.every(category => category === 'money' || category === 'security') || !Number.isSafeInteger(urgent.window_ms) || urgent.window_ms < 1 || urgent.window_ms > 7_200_000) throw new Error('notices policy: urgent_question is not valid'); // not-policy: upper safety bound of two hours
  return policy;
}

let cached: NoticePolicy | undefined;
export const noticePolicy = (): NoticePolicy => cached ??= parseNoticePolicy(readFileSync(join(defaultGraphsDir(), 'policies', 'notices.yaml'), 'utf8'));

export function noticeKind(kind: string): NoticeKind {
  const words = noticePolicy().kinds[kind];
  if (!words) throw new Error(`notices policy: no kind ${kind}`);
  return words;
}

/** The push of one kind. It takes no name and no text on purpose: nothing of the person's work can reach a locked screen. */
export function noticePush(kind: string, rest: Pick<PushPayload, 'url' | 'tag' | 'data'>, n = 1): PushPayload {
  const words = noticeKind(kind), line = (said: Said) => said[1].replace('{n}', String(n));
  return { title: words.ko[0], body: line(words.ko), en: { title: words.en[0], body: line(words.en) }, kind, ...rest };
}
