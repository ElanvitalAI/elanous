// When the sign-up button may be pressed without a question: the person's own line asks for it at this very site, and nothing on the
// page speaks of money. The function runs in the page's isolated world. What it reads there is data: shown and kept, never followed.
import policy from '../../graphs/policies/browser-sign-up-press.yaml';
import { SIGN_UP_PAGE } from './browser-sign-up-page.js';
import { MARK_END, MESSAGE_END, ownerSite, sitesNamed } from './person-named-site.js';
import { READ_DOCUMENT, termsRules } from './sign-up-terms.js';

export const pressRules = policy as { ask: string[]; not: string[]; other_way: string[]; money: string[]; address_money: string[]; amount: string; documents: string[]; agrees: string[]; kept_requests: number };
const has = (text: string, list: readonly string[]) => list.some(word => text.toLowerCase().includes(word));

/** The person's last line that asks to sign up at this site and at no other: the mark of its message. Taken back by a later line, or
 *  without a mark: undefined. */
export function askedToSignUp(host: string, messages: string): string | undefined {
  const site = ownerSite(host);
  const lines = messages.split(MESSAGE_END).flatMap(message => { const [, mark, text] = new RegExp(`^(\\d+)${MARK_END}([^]*)$`, 'u').exec(message) ?? []; return (text ?? message).split('\n').map(line => ({ mark, text: line.trim() })); }).filter(line => line.text);
  for (const { mark, text } of lines.reverse()) {
    if (has(text, pressRules.not)) return;
    if (!has(text, pressRules.ask)) continue;
    const named = sitesNamed(text);
    return named.size === 1 && named.has(site) ? mark : undefined;
  }
  return;
}

/** The button makes the account with the password of the form, not with another company's sign-in. */
export const isSignUpButton = (labels: readonly string[], signUp: readonly string[], signIn: readonly string[]): boolean =>
  labels.some(label => has(label, signUp)) && !labels.some(label => has(label, signIn) || has(label, pressRules.other_way));

export interface SignUpLook { /** What a relative address on this page counts from. */ base: string; money?: string; agreed: { text: string; link: string; read?: true }[] }
/** In-page: null when this is not surely a sign-up page with one form. */
export const LOOK_AT_SIGN_UP = `(async () => {
  const press = ${JSON.stringify(pressRules)}, rules = ${JSON.stringify(termsRules)};
  if (!(${SIGN_UP_PAGE})(document)) return null;
  const form = Array.from(document.querySelectorAll('input[type=password]')).find(el => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; })?.form;
  if (!form) return null;
  const has = (text, list) => list.find(word => text.toLowerCase().includes(word)), clean = text => (text || '').replace(/\\s+/g, ' ').trim();
  // The words of a long terms text stand in a box of their own that scrolls: nearly every such text names a paid service.
  const long = el => { for (let up = el; up && up !== document.body; up = up.parentElement) if (up.scrollHeight > up.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(up).overflowY)) return true; return false; };
  // An optional box that is off agrees to nothing.
  const off = el => { const box = el.closest('label')?.control; return !!box && box.type === 'checkbox' && !box.checked; };
  const textOf = (root, all) => {
    const out = [], walk = document.createTreeWalker(root, 4);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) { const el = node.parentElement; if (el && !el.closest('script, style, noscript, template') && (all || (!el.closest('textarea') && !off(el) && !long(el)))) out.push(node.data); }
    return clean(out.join(' '));
  };
  const near = [textOf(form, false), document.title, ...Array.from(document.querySelectorAll('h1, h2, h3')).map(el => el.textContent),
    ...Array.from(form.querySelectorAll('button, input[type=submit], input[type=button]')).map(el => [el.value, el.getAttribute('aria-label')].join(' '))].join(' ');
  // A choice that is made already counts with its name and its value; of a field that somebody writes in, only the name.
  const chosen = Array.from(form.elements).filter(el => el.name && (!['checkbox', 'radio'].includes(el.type) || el.checked) && el.type !== 'password')
    .map(el => el.name + ' ' + (['hidden', 'checkbox', 'radio', 'select-one', 'select-multiple'].includes(el.type) ? el.value : '')).join(' ');
  let money = has(near, press.money) || new RegExp(press.amount, 'iu').exec(near)?.[0] || has([textOf(document.body, true), ...Array.from(document.querySelectorAll('textarea')).map(el => el.value)].join(' '), rules.paid_document)
    || has(location.pathname + location.search, press.address_money) || has(chosen, press.address_money);
  const agreed = [], until = Date.now() + rules.documents_ms;
  for (const link of Array.from(document.querySelectorAll('a[href]')).filter(a => /^https:/.test(a.href) && a.href.split('#')[0] !== location.href.split('#')[0] && has(a.textContent, press.documents))) {
    let said = link; while (said.parentElement && said.parentElement !== document.body && !has(said.textContent, press.agrees) && clean(said.parentElement.textContent).length <= rules.text_chars * 2) said = said.parentElement;
    if (!has(said.textContent, press.agrees) || said.querySelector('input, [role=checkbox], [role=switch]') || link.closest('label') || agreed.some(one => one.link === link.href)) continue;
    if (agreed.length >= rules.documents) break;
    const text = money ? undefined : await (${READ_DOCUMENT})(link.href, rules, until);
    money ||= text && has(text, rules.paid_document);
    agreed.push({ text: clean(said.textContent).slice(0, rules.text_chars), link: link.href, ...(text ? { read: true } : {}) });
  }
  return { base: document.baseURI, ...(money ? { money } : {}), agreed };
})()`;
