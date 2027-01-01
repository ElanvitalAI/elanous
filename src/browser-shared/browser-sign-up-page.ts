// A page where somebody makes a new account has password fields too. It is no sign-in page: the AI fills the rest of the form,
// and the person types the passwords and agrees to the terms. Anything not surely a sign-up page counts as a sign-in page.
import browser from '../../graphs/policies/desktop-browser-policy.js';
import policy from '../../graphs/policies/browser-page-interaction.yaml';
import { SECRET_FIELD } from './browser-secret-fields.js';

const handoff = (browser as unknown as { handoff: { payment_field_selectors: string[]; otp_selectors: string[] } }).handoff;
const words = policy.sign_up;

/** In-page function: is this document surely a sign-up page? */
export const SIGN_UP_PAGE = `(doc => {
  try {
    const shown = el => {
      const box = el.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return false;
      for (let node = el; node; node = node.parentElement) {
        const style = (node.ownerDocument.defaultView || window).getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
      }
      return true;
    };
    const all = selector => Array.from(doc.querySelectorAll(selector)).filter(shown);
    const has = (text, list) => list.some(word => text.includes(word));
    // Passwords the person shows as plain text are still the passwords of this form.
    const typed = all('input').filter(el => el.type === 'password');
    const passwords = typed.length > 0 ? typed : all('input').filter(${SECRET_FIELD});
    if (passwords.length === 0 || passwords.length > 2 || passwords.some(el => el.form !== passwords[0].form)) return false;
    if (all(${JSON.stringify([...handoff.payment_field_selectors, ...handoff.otp_selectors].join(', '))}).length > 0) return false;
    const says = el => [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), ...Array.from(el.labels || []).map(label => label.textContent)].filter(Boolean).join(' ').toLowerCase();
    const fills = passwords.map(el => (el.getAttribute('autocomplete') || '').toLowerCase());
    if (fills.some(fill => fill.includes('current-password')) || passwords.some(el => has(says(el), ${JSON.stringify(words.old_password_words)}))) return false;
    const form = passwords[0].form;
    const mine = selector => all(selector).filter(el => (el.form || null) === form);
    const others = mine('input, select, textarea').filter(el => !passwords.includes(el) && !el.disabled && !el.readOnly
      && !['password', 'hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'search', 'file'].includes(el.type));
    if (others.length === 0) return false;
    const senders = mine('button, input[type=submit], input[type=image], input[type=button]').filter(el => !form || el.type !== 'button')
      .map(el => [el.textContent, el.value, el.getAttribute('aria-label'), el.getAttribute('alt')].filter(Boolean).join(' ').toLowerCase());
    const signUp = ${JSON.stringify(words.words)};
    if (senders.some(text => has(text, ${JSON.stringify(words.sign_in_words)})) && !senders.some(text => has(text, signUp))) return false;
    const named = has([doc.title, ...all('h1, h2, h3, legend').map(el => el.textContent), ...senders].join(' ').toLowerCase(), signUp);
    const fresh = fills.some(fill => fill.includes('new-password'));
    if (passwords.length === 2 && (fresh || named || has(says(passwords[1]), ${JSON.stringify(words.repeat_words)}))) return true;
    return (fresh && named) || ((fresh || named) && others.length > 1);
  } catch { return false; }
})`;

/** In-page function: a box on such a page that agrees to something. It is the person's own to press. */
export const OWN_AGREEMENT = `(target => {
  const isBox = node => !!node && ((node.tagName === 'INPUT' && ['radio', 'checkbox'].includes(node.type)) || ['radio', 'checkbox', 'switch'].includes(node.getAttribute('role')));
  const box = isBox(target) ? target : target.closest('[role=checkbox], [role=radio], [role=switch]') || target.closest('label')?.control;
  if (!isBox(box)) return false;
  const byId = ids => (ids || '').split(/\\s+/).filter(Boolean).map(id => box.getRootNode().getElementById?.(id)?.textContent || '').join(' ');
  const group = box.closest('fieldset, [role=radiogroup], [role=group]');
  const own = [box.getAttribute('aria-label'), byId(box.getAttribute('aria-labelledby')), ...Array.from(box.labels || []).map(label => label.textContent), box.tagName === 'INPUT' ? '' : box.textContent].join(' ').trim();
  const text = [own || box.parentElement?.textContent, box.name, box.id, group?.getAttribute('aria-label'), byId(group?.getAttribute('aria-labelledby')), group?.querySelector('legend')?.textContent].filter(Boolean).join(' ').toLowerCase();
  return ${JSON.stringify(words.agree_words)}.some(word => text.includes(word)) && (${SIGN_UP_PAGE})(box.ownerDocument);
})`;
