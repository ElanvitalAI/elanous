// The boxes of a sign-up page that agree to something: which are required, which are optional, and whether one costs money.
// The two functions run in the page's isolated world. What they read there is data: it is shown and kept, never followed.
import interaction from '../../graphs/policies/browser-page-interaction.yaml';
import policy from '../../graphs/policies/browser-sign-up-terms.yaml';
import { SIGN_UP_PAGE } from './browser-sign-up-page.js';

export const termsRules = policy as {
  all: string[]; required: string[]; optional: string[]; age: string; age_not: string[]; paid_box: string[]; paid_document: string[];
  boxes: number; text_chars: number; documents: number; document_bytes: number; documents_ms: number; kept: number;
};
const signUp = (interaction as { sign_up: { words: string[]; sign_in_words: string[]; agree_words: string[] } }).sign_up;

export type TermKind = 'required' | 'optional' | 'all' | 'unclear';
export interface Term { text: string; kind: TermKind; checked: boolean; age?: number; link?: string; read?: boolean }
export interface TermsPage { terms: Term[]; paid?: string }
/** What is kept for the person to read afterwards. */
export interface Agreement { host: string; page: string; when: string; agreed: { text: string; link?: string }[]; left: string[] }

const HAS = `const has = (text, list) => list.find(word => text.toLowerCase().includes(word));`;
/** In-page function: the words of a document of this same site, without the person's sign-in, only to look for those that mean money. */
export const READ_DOCUMENT = `(async (link, rules, until) => {
  if (new URL(link).origin !== location.origin) return;
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), Math.max(0, until - Date.now()));
  try {
    const answer = await fetch(link, { credentials: 'omit', signal: stop.signal }), size = Number(answer.headers.get('content-length') || 0);
    if (!answer.ok || size > rules.document_bytes || new URL(answer.url || link).origin !== location.origin || !/html|plain/.test(answer.headers.get('content-type') || '')) return;
    const text = (new DOMParser().parseFromString((await answer.text()).slice(0, rules.document_bytes), 'text/html').body?.textContent || '').replace(/\\s+/g, ' ').trim();
    return text.length > rules.text_chars ? text : undefined;
  } catch { return; /* It was not read. The answer says so. */ } finally { clearTimeout(timer); }
})`;

/** In-page: null when this is no page to join, or it has no such box. The boxes are remembered in the isolated world for the press. */
export const LOOK_AT_TERMS = `(async () => {
  const rules = ${JSON.stringify(termsRules)}, signUp = ${JSON.stringify(signUp.words)}, signIn = ${JSON.stringify(signUp.sign_in_words)}, agree = ${JSON.stringify(signUp.agree_words)};
  ${HAS}
  const clean = text => (text || '').replace(/\\s+/g, ' ').trim();
  const seen = el => { const box = el.getBoundingClientRect(), style = getComputedStyle(el); return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
  const byId = (box, ids) => (ids || '').split(/\\s+/).filter(Boolean).map(id => box.getRootNode().getElementById?.(id)?.textContent || '').join(' ');
  const BOX = 'input[type=checkbox], [role=checkbox], [role=switch]';
  const ownText = box => clean([box.getAttribute('aria-label'), byId(box, box.getAttribute('aria-labelledby')), ...Array.from(box.labels || []).map(label => label.textContent), box.tagName === 'INPUT' ? '' : box.textContent].filter(Boolean).join(' '));
  const boxes = Array.from(document.querySelectorAll(BOX)).filter(box => !(box.closest('[role=checkbox], [role=switch]') !== box && box.tagName === 'INPUT' && box.closest('[role=checkbox], [role=switch]')))
    .filter(box => seen(box) || Array.from(box.labels || []).some(seen));
  // The widest part of the page around a box that holds no other box: its words and its links are the box's own.
  const rowOf = box => {
    let row = box;
    for (let up = box.parentElement; up && up !== document.body && up.tagName !== 'FORM' && up.tagName !== 'FIELDSET'; up = up.parentElement) {
      if (Array.from(up.querySelectorAll(BOX)).some(other => other !== box && !box.contains(other) && !other.contains(box)) || up.querySelector('input:not([type=checkbox]):not([type=hidden]), select, textarea, button[type=submit]') || clean(up.textContent).length > rules.text_chars * 2) break;
      row = up;
    }
    return row;
  };
  const found = boxes.map(box => { const row = rowOf(box); return { box, row, text: ownText(box) || clean(row.textContent), around: clean(row.textContent) + ' ' + ownText(box) }; })
    .filter(one => has(one.text, agree) || has(one.around, rules.required) || has(one.text, rules.optional) || has(one.text, rules.all) || new RegExp(rules.age, 'iu').test(one.text)).slice(0, rules.boxes);
  if (!found.length) return null;
  const words = selector => Array.from(document.querySelectorAll(selector)).filter(seen).map(el => el.textContent || el.value).join(' '), senders = words('button, input[type=submit]');
  if (!(${SIGN_UP_PAGE})(document) && (!has([document.title, words('h1, h2, h3, legend'), senders].join(' '), signUp) || has(senders, signIn))) return null;
  const forms = new Set(found.map(one => one.box.closest('form') || document.body));
  let paid, documents = 0; const until = Date.now() + rules.documents_ms;
  for (const form of forms) paid ||= has([form.innerText ?? form.textContent, ...Array.from(form.querySelectorAll('textarea')).map(el => el.value)].join(' '), rules.paid_document);
  const terms = [];
  for (const one of found) {
    const required = !!has(one.around, rules.required) || one.box.required === true || one.box.getAttribute('aria-required') === 'true';
    const marked = !!has(one.around, rules.required), optional = !!has(one.around, rules.optional), age = new RegExp(rules.age, 'iu').exec(one.text);
    const kind = has(one.text, rules.all) ? 'all' : marked && has(one.around, ['선택', 'optional']) ? 'unclear' : required ? 'required' : optional ? 'optional' : age || has(one.text, agree) ? 'required' : 'unclear';
    one.kind = kind;
    const term = { text: one.text.slice(0, rules.text_chars), kind, checked: one.box.checked === true || one.box.getAttribute('aria-checked') === 'true' };
    if (age && kind === 'required') { if (has(one.text, rules.age_not)) term.kind = one.kind = 'unclear'; else term.age = Number(age[1] || age[2] || age[3]); }
    const link = Array.from(new Set([...one.row.querySelectorAll('a[href]'), ...one.box.closest('label')?.querySelectorAll('a[href]') || []])).map(a => a.href).find(href => /^https:/.test(href) && href.split('#')[0] !== location.href.split('#')[0]);
    if (link) term.link = link;
    if (one.kind === 'required') {
      paid ||= has(one.around, rules.paid_box);
      if (link && !paid && new URL(link).origin === location.origin && documents++ < rules.documents) {
        const text = await (${READ_DOCUMENT})(link, rules, until);
        if (text) { term.read = true; paid ||= has(text, rules.paid_document); }
      }
    }
    terms.push(term);
  }
  globalThis.__elanousTerms = { page: location.href, found };
  return { terms, ...(paid ? { paid } : {}) };
})()`;

/** In-page: ticks the boxes with these numbers, turns the optional ones off, and answers what is ticked in the end. */
export const tickTerms = (numbers: readonly number[]): string => `(async () => {
  const kept = globalThis.__elanousTerms; delete globalThis.__elanousTerms;
  if (!kept || kept.page !== location.href || kept.found.some(one => !one.box.isConnected)) return null;
  const on = box => box.checked === true || box.getAttribute('aria-checked') === 'true';
  const press = async box => { if (box.disabled || box.getAttribute('aria-disabled') === 'true') return; box.click(); await new Promise(resolve => setTimeout(resolve, 0)); };
  for (const number of ${JSON.stringify(numbers)}) { const one = kept.found[number]; if (one && one.kind === 'required' && !on(one.box)) await press(one.box); }
  // A page may tick these together with the others, or have them ticked from the beginning.
  for (const one of kept.found) if (one.kind === 'optional' && on(one.box)) await press(one.box);
  return kept.found.map(one => on(one.box));
})()`;

/** Full years on this day. */
export function yearsSince(birth: string, now = new Date()): number | undefined {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(birth) ?? [];
  if (!year) return;
  const past = now.getMonth() + 1 > Number(month) || (now.getMonth() + 1 === Number(month) && now.getDate() >= Number(day));
  return now.getFullYear() - Number(year) - (past ? 0 : 1);
}
