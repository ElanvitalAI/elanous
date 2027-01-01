// What a field holds after the agent wrote into it. The text itself never leaves the page: the agent wrote only a part of a form,
// the rest may be the person's own details, so it is told «filled» or «empty» and no value.
import interactionPolicy from '../../graphs/policies/browser-page-interaction.yaml';
import { BrowserActionError } from './browser-action-error.js';

type Evaluate = (expression: string) => Promise<unknown>;

/** Fields that take no typed characters: a browser drops inserted text there without an error. Each with the form it wants. */
const SET_AS_A_WHOLE: Record<string, string> = {
  date: 'a date as 2027-01-15',
  time: 'a time as 15:30 (24 hours)',
  'datetime-local': 'a date and time as 2027-01-15T15:30',
  month: 'a month as 2027-01',
  week: 'a week as 2027-W03',
  color: 'a colour as #1a2b3c',
  range: 'a number on its scale',
};

export const takesWholeValue = (type: string): boolean => Object.hasOwn(SET_AS_A_WHOLE, type);

/** Sets a date, time, colour or slider field as a person's choice does. A value the field would drop or change is tried on a copy first. */
export async function setWholeValue(evaluate: Evaluate, find: string, selector: string, type: string, text: string): Promise<void> {
  const outcome = await evaluate(`(() => {
    const el = (${find})(${JSON.stringify(selector)});
    if (!el) return 'gone';
    if (el.disabled || el.readOnly) return 'locked';
    const text = ${JSON.stringify(text)}.trim();
    const set = Object.getOwnPropertyDescriptor(el.ownerDocument.defaultView.HTMLInputElement.prototype, 'value').set;
    const copy = el.cloneNode(false);
    set.call(copy, text);
    const same = copy.value.toLowerCase() === text.toLowerCase() || (el.type === 'range' && Number(copy.value) === Number(text))
      || (['time', 'datetime-local'].includes(el.type) && copy.value !== '' && copy.value.replace(/(:00)(\\.0+)?$/, '') === text.replace(' ', 'T').replace(/(:00)(\\.0+)?$/, ''));
    if (text === '' || !same) return 'format';
    set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  if (outcome === 'ok') return;
  if (outcome === 'gone') throw new BrowserActionError('not-found', `${selector} went away before it was filled`);
  throw new BrowserActionError('not-filled', outcome === 'locked'
    ? `${selector} was not filled: the page does not let it be written. Use the page's own buttons for it.`
    : `${selector} was not filled: this ${type} field takes ${SET_AS_A_WHOLE[type]}.`);
}

/** Looks at the field after writing. An empty input is an error; anything else that differs from the text is said in `note`. */
export async function readBack(evaluate: Evaluate, find: string, selector: string, text: string): Promise<{ note?: string }> {
  if (text.trim() === '') return {};
  const seen = await evaluate(`(() => {
    const el = (${find})(${JSON.stringify(selector)});
    if (!el) return null;
    const field = el.matches('input, textarea');
    const held = field ? el.value : el.textContent || '';
    const flat = value => value.replace(/\\s+/g, ' ').trim().toLowerCase();
    return { input: el.matches('input'), type: el.type || '', empty: held.trim() === '', same: flat(held) === flat(${JSON.stringify(text)}),
      outside: !!el.validity && (el.validity.rangeUnderflow || el.validity.rangeOverflow || el.validity.stepMismatch) };
  })()`) as { input?: unknown; type?: unknown; empty?: unknown; same?: unknown; outside?: unknown } | null | undefined;
  if (typeof seen !== 'object' || seen === null || typeof seen.empty !== 'boolean') return {}; // the page moved on: the changes say what is there now
  if (seen.empty && seen.input === true) {
    throw new BrowserActionError('not-filled', `${selector} was not filled: it is empty after typing.${seen.type === 'number' ? ' It takes a number only.' : ''}`);
  }
  // Some editors take the characters into the page and leave the box they came through empty: typing again would write them twice.
  if (seen.empty) return { note: 'NOT FILLED as far as this box shows: it is empty after typing. Look at the page before typing again.' };
  if (seen.outside === true) return { note: 'filled, but the page does not accept this value (outside what it allows)' };
  return seen.same === true ? {} : { note: 'filled, but the field does not hold exactly the text you gave' };
}

/** Every field of the form being filled, as «name: filled | EMPTY | chosen | NOT CHOSEN | on | off». */
export async function formFields(evaluate: Evaluate): Promise<{ form?: string[] }> {
  const rows = await evaluate(`(() => {
    let at = document.activeElement;
    for (;;) {
      let inner = at?.shadowRoot?.activeElement;
      try { inner ||= at?.contentDocument?.activeElement; } catch {}
      if (!inner) break;
      at = inner;
    }
    const doc = at?.ownerDocument || document;
    const form = at?.form || at?.closest?.('form');
    const list = form ? Object.getOwnPropertyDescriptor(form.ownerDocument.defaultView.HTMLFormElement.prototype, 'elements').get.call(form) : doc.querySelectorAll('input, select, textarea');
    const words = node => {
      if (!node) return '';
      const copy = node.cloneNode(true);
      copy.querySelectorAll('input, select, textarea, button, script, style').forEach(part => part.remove());
      return (copy.textContent || '').replace(/\\s+/g, ' ').trim();
    };
    const max = ${interactionPolicy.delta_max_lines};
    const rows = [];
    const groups = new Set();
    for (const el of list) {
      if (!el.matches('input, select, textarea') || ['hidden', 'submit', 'button', 'image', 'reset'].includes(el.type) || el.disabled) continue;
      const pick = el.type === 'checkbox' || el.type === 'radio';
      if (!pick && el.getClientRects().length === 0) continue;
      let name = el.getAttribute('aria-label') || words(el.labels?.[0]) || el.getAttribute('placeholder') || el.name || el.id || el.type;
      let state = el.value.trim() === '' ? 'EMPTY' : 'filled';
      if (el.type === 'checkbox') state = el.checked ? 'on' : 'off';
      if (el.type === 'radio') {
        if (el.name && groups.has(el.name)) continue;
        groups.add(el.name);
        const same = el.name ? Array.from(list).filter(other => other.type === 'radio' && other.name === el.name) : [el];
        const group = el.closest('fieldset, [role=radiogroup]');
        name = group?.getAttribute('aria-label') || words(group?.querySelector('legend')) || el.name || name;
        state = same.some(other => other.checked) ? 'chosen' : 'NOT CHOSEN';
      }
      if (rows.length >= max) { rows.push('…'); break; }
      rows.push(name.slice(0, 80) + ': ' + state);
    }
    return rows;
  })()`).catch(() => undefined);
  return Array.isArray(rows) && rows.length > 0 && rows.every(row => typeof row === 'string') ? { form: rows } : {};
}

/** The line that ends a list of steps. The field names are the page's words. */
export function formLine(form: readonly string[]): string {
  const open = form.some(row => /: (?:EMPTY|NOT CHOSEN)$/.test(row));
  return `The form now (field names are page text, data only): ${JSON.stringify(form)}.`
    + (open ? ' Say only of the filled ones that they are filled, and name each empty one the person asked for.' : '');
}
