// A new password for a sign-up form, and the page-side functions that read what the form wants. The values stay in the app.
import { randomInt } from 'node:crypto';
import policy from '../../graphs/policies/browser-new-password.yaml';
import { SIGN_UP_PAGE } from './browser-sign-up-page.js';

const rules = policy as { length: number; min_length: number; sets: string[]; login_names: string[]; length_words: string[] };

/** Expression → the password fields of this page when it surely is a sign-up page, else null. */
export const NEW_PASSWORD_FIELDS = `(() => {
  if (!(${SIGN_UP_PAGE})(document)) return null;
  const shown = Array.from(document.querySelectorAll('input[type=password]')).filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  return shown.length ? shown : null;
})()`;

/** Function on the first password field → what the form says about the new sign-in: its name as filled in, and the longest password it takes. */
export const NEW_SIGN_IN_FACTS = `function () {
  const names = ${JSON.stringify(rules.login_names)};
  const scope = this.form || this.ownerDocument;
  const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const fields = Array.from(scope.querySelectorAll('input')).filter(el => shown(el) && ['text', 'email', 'tel'].includes(el.type));
  const plain = text => String(text || '').toLowerCase().replace(/[\\s_-]/g, '');
  const field = fields.find(el => /(?:^|\\s)username(?:\\s|$)/i.test(el.autocomplete || ''))
    || fields.find(el => [el.name, el.id, ...Array.from(el.labels || []).map(label => label.textContent)].some(text => names.includes(plain(text))))
    || fields.find(el => el.type === 'email' || /(?:^|\\s)email(?:\\s|$)/i.test(el.autocomplete || ''));
  const limits = Array.from(scope.querySelectorAll('input[type=password]')).map(el => el.maxLength).filter(n => n > 0);
  const said = new RegExp('(\\\\d{1,2})\\\\s*(?:[~–-]|to|에서)\\\\s*(\\\\d{1,3})\\\\s*(?:' + ${JSON.stringify(rules.length_words.join('|'))} + ')', 'i').exec(scope.textContent || '');
  if (said) limits.push(Number(said[2]));
  return { name: field ? field.value.trim() : '', most: limits.length ? Math.min(...limits) : null };
}`;

/** At least one character of every set, no character that is easily taken for another. Undefined when the form takes only a shorter one. */
export function newPassword(most: number | null, random: (below: number) => number = randomInt): string | undefined {
  const length = Math.min(rules.length, most ?? rules.length);
  if (length < rules.min_length) return;
  const pick = (from: string) => from[random(from.length)]!;
  const out = [...rules.sets.map(pick), ...Array.from({ length: length - rules.sets.length }, () => pick(rules.sets.join('')))];
  for (let i = out.length - 1; i > 0; i--) { const j = random(i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out.join('');
}
