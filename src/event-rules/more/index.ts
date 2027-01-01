import { checkChoices, type RuleChoice } from './choices.js';
import { late } from './late.js';
import { open } from './open.js';
import { stateFieldValid } from './state.js';

// Add one setting per line, sorted by name.
const settings = () => [
  { name: 'choices', check: (value: unknown) => { checkChoices(value); return true; } },
  late,
  open,
  { name: 'stateField', check: stateFieldValid },
];
export type RuleMore = Readonly<Record<string, unknown>> & { readonly choices?: readonly RuleChoice[]; readonly late?: number; readonly open?: string; readonly stateField?: string };
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** New values must all be known and valid. */
export function checkMore(value: unknown, maximum: number): RuleMore {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new Error('more');
  const out: Record<string, unknown> = {};
  for (const [name, item] of Object.entries(value)) {
    const setting = settings().find(one => one.name === name);
    if (!setting || !setting.check(item, maximum)) throw new Error('more');
    out[name] = item;
  }
  return out;
}

/** A newer file can have settings this version does not understand. */
export function readMore(value: unknown): RuleMore {
  try {
    const parsed: unknown = typeof value === 'string' ? JSON.parse(value) : value;
    if (!isRecord(parsed)) return {};
    const out: Record<string, unknown> = {};
    for (const setting of settings()) {
      const item = parsed[setting.name];
      try {
        if (item !== undefined && setting.check(item, Number.MAX_SAFE_INTEGER)) out[setting.name] = item;
      } catch { /* Never use an invalid stored setting. */ }
    }
    return out;
  } catch { return {}; }
}
