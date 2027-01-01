import { checkChoices } from './choices.js';
import { checkOpen } from './open.js';
import { checkMore as checkKnownMore, readMore as readKnownMore, type RuleMore as KnownMore } from './index.js';
import { checkWhen, type RuleWhen } from './when.js';

export type RuleMore = KnownMore & Readonly<{ when?: RuleWhen; restUntil?: number; open?: string }>;

/** Lateness, in minutes, before an event is no longer acted on. */
export const late = {
  name: 'late',
  check(value: unknown, maximum: number): boolean {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= maximum;
  },
};

/** Validate new settings, including the rule's execution conditions. */
export function checkMore(value: unknown, maximum: number): RuleMore {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('more');
  const { when, open, ...other } = value as Record<string, unknown>;
  const checkedOpen = open === undefined ? undefined : checkOpen(open);
  return { ...checkKnownMore(other, maximum), ...(when === undefined ? {} : { when: checkWhen(when) }), ...(checkedOpen ? { open: checkedOpen } : {}) };
}

/** Keep old and newer rows readable, but never silently discard an invalid condition. */
export function readMore(value: unknown): RuleMore {
  let parsed: unknown;
  try { parsed = typeof value === 'string' ? JSON.parse(value) : value; } catch { return {}; }
  const known: RuleMore = readKnownMore(parsed);
  if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
    try { const open = checkOpen((parsed as Record<string, unknown>).open); if (open) Object.assign(known, { open }); } catch {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return known;
  const row = parsed as Record<string, unknown>;
  // Invalid stored choices must not turn the rule back into its ordinary action.
  if (Object.hasOwn(row, 'choices')) {
    try { checkChoices(row.choices); } catch { throw new Error('Invalid stored rule settings'); }
  }
  const restUntil = typeof row.restUntil === 'number' && Number.isSafeInteger(row.restUntil) && row.restUntil > 0 ? row.restUntil : undefined;
  const more = { ...known, ...(restUntil === undefined ? {} : { restUntil }) };
  if (!Object.hasOwn(row, 'when')) return more;
  try { return { ...more, when: checkWhen(row.when) }; }
  catch { throw new Error('Invalid stored rule settings'); }
}

export const moreWords = Object.freeze({ late: '늦으면 하지 않기' });
