// Choosing an option in a form changes nothing outside the page until the form is sent, so it needs no question.
// Everything that is not surely such a choice still asks: a switch, a page without a form to send, a box that agrees to something.
import policy from '../../graphs/policies/browser-page-interaction.yaml';

/** In-page function: is this element a radio button or a checkbox (or its label) that only chooses? Unsure means no. */
export const FORM_CHOICE = `(target => {
  const isBox = node => !!node && ((node.tagName === 'INPUT' && ['radio', 'checkbox'].includes(node.type) && !node.hasAttribute('role'))
    || (['radio', 'checkbox'].includes(node.getAttribute('role')) && !node.closest('a[href]') && (node.tagName !== 'BUTTON' || node.type === 'button')));
  const label = target.closest('label');
  const box = isBox(target) ? target : label?.control;
  if (!isBox(box) || box.disabled || box.getAttribute('aria-disabled') === 'true') return false;
  if (box !== target && target.closest('a[href], button')) return false;
  const form = box.form || box.closest('form');
  if (!form) return false;
  const Form = form.ownerDocument.defaultView.HTMLFormElement;
  const controls = Array.from(Object.getOwnPropertyDescriptor(Form.prototype, 'elements').get.call(form));
  // The form has its own button to send it: this press is not the one that sends.
  if (!controls.some(control => control !== box && !isBox(control) && ['submit', 'image', 'button'].includes(control.type))) return false;
  const own = [box, target, form, ...Array.from(box.labels || [])];
  if (own.some(node => Array.from(node.attributes).some(({ name, value }) => /^on(change|input|click)$/.test(name) && /submit|location|fetch|send|post/i.test(value)))) return false;
  const root = box.getRootNode();
  const byId = ids => (ids || '').split(/\\s+/).filter(Boolean).map(id => root.getElementById?.(id)?.textContent || '').join(' ');
  const group = box.closest('fieldset, [role=radiogroup], [role=group]');
  const shown = [box.getAttribute('aria-label'), byId(box.getAttribute('aria-labelledby')), ...Array.from(box.labels || []).map(node => node.textContent), box.tagName === 'INPUT' ? '' : box.textContent].join(' ').trim();
  const words = [shown || box.parentElement?.textContent || '', box.name, box.id, box.value, byId(box.getAttribute('aria-describedby')),
    group?.getAttribute('aria-label'), byId(group?.getAttribute('aria-labelledby')), group?.querySelector('legend')?.textContent].filter(Boolean).join(' ').toLowerCase();
  if (!(shown || box.parentElement?.textContent || '').trim() || ${JSON.stringify(policy.choice_asks_words)}.some(word => words.includes(word))) return false;
  // The press lands on the choice itself, not on something laid over it.
  const at = target.getBoundingClientRect();
  const hit = root.elementFromPoint?.(at.left + at.width / 2, at.top + at.height / 2);
  if (!hit) return false;
  if (hit === target || target.contains(hit)) return !hit.closest('a[href]') && (hit === target || !hit.closest('button') || hit.closest('button') === target);
  return Array.from(box.labels || []).some(node => node.contains(hit)) && !hit.closest('a[href], button');
})`;

const ASKS = JSON.stringify([...new Set([...policy.choice_asks_words, ...policy.press_asks_words])]);
/** In-page: the words in these texts that agree, send, spend or delete. «border» holds no «order». */
export const SAYS_WHICH = `(texts => {
  const said = texts.filter(Boolean).join(' ').toLowerCase();
  return ${ASKS}.filter(word => /^[a-z ]+$/.test(word) ? new RegExp('(^|[^a-z])' + word + '(?![a-z])').test(said) : said.includes(word));
})`;
const SAYS_MORE = `(texts => (${SAYS_WHICH})(texts).length > 0)`;

/** In-page function: a plain link to another page that happens to stand in a form. Shops put their whole page into one. */
export const FORM_LINK = `(el => {
  const link = el.closest('a[href]');
  if (!link || !link.closest('form') || link.matches('[role=button], [onclick], [download]') || (el !== link && el.closest('button, input, [role=button]'))) return false;
  if (Array.from(link.attributes).some(({ name }) => /^data-(method|confirm|remote|turbo)/.test(name))) return false;
  let to; try { to = new URL(link.href); } catch (_) { return false; }
  if (!/^https?:$/.test(to.protocol) || link.href.split('#')[0] === location.href.split('#')[0]) return false;
  return !(${SAYS_MORE})([link.textContent, link.getAttribute('aria-label'), link.title, ...Array.from(link.querySelectorAll('img')).map(img => img.alt), to.pathname, to.search]);
})`;

/** In-page: a button that puts a list in another order, or a box that narrows the results of a search. Both only read.
 *  Outside a search a box without a form may switch a setting, so there it is unsure. */
const SORTS_OR_FILTERS = `(el => {
  const attributes = node => Array.from(node.attributes).some(({ name, value }) => /^on/.test(name) && /submit|fetch|send|post|cart|buy|pay/i.test(value));
  const bare = text => (text || '').replace(/\\s+/g, '').toLowerCase();
  const drawn = node => ['checkbox', 'radio'].includes(node?.getAttribute('role')) ? node.getAttribute('role') : '';
  if (!drawn(el) && (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button')) {
    // «11번가 랭킹순»: a shop may put its own name before the order. A title word that buys, sends or agrees is no name: «구매 낮은 가격순» keeps it and asks.
    const shops = (el.ownerDocument.title || '').split(/[|:·-]|\\s/).map(bare).filter(word => word.length > 1 && !(${SAYS_MORE})([word])), own = text => text.slice(shops.find(word => text.startsWith(word))?.length ?? 0) || text;
    const said = [el.textContent, el.getAttribute('aria-label')].map(bare).filter(Boolean).map(own);
    return said.length > 0 && said.every(text => ${JSON.stringify(policy.sort_labels)}.includes(text)) && !attributes(el);
  }
  const box = el.tagName === 'INPUT' || drawn(el) ? el : el.closest('label')?.control;
  const kind = drawn(box) || (box?.tagName === 'INPUT' && !box.hasAttribute('role') ? box.type : '');
  if (!['checkbox', 'radio'].includes(kind) || box.disabled || box.getAttribute('aria-disabled') === 'true' || box.form || box.closest('form')) return false;
  const doc = box.ownerDocument, looked = Array.from(new URL(doc.location.href).searchParams.values()).map(bare).filter(value => value.length > 1);
  if (!Array.from(doc.querySelectorAll('input:not([type]), input[type=text], input[type=search]')).some(field => looked.includes(bare(field.value)))) return false;
  const root = box.getRootNode(), byId = (node, name) => (node?.getAttribute(name) || '').split(/\\s+/).filter(Boolean).map(id => root.getElementById?.(id)?.textContent || '').join(' ');
  const labels = Array.from(box.labels || []), shown = [...labels.map(label => label.textContent), box.getAttribute('aria-label'), byId(box, 'aria-labelledby'), box.title, box.tagName === 'INPUT' ? '' : box.textContent];
  const near = box.closest('fieldset, [role=group], [role=radiogroup], [role=row], tr, dl, ul, ol');
  // One of several that stand together: a box on its own may be anything.
  if (!near || near.querySelectorAll('input[type=' + kind + '], [role=' + kind + ']').length < 2 || !shown.some(text => bare(text))) return false;
  if ([box, el, ...labels].some(attributes) || (el !== box && labels.some(label => label.querySelector('a[href], button')))) return false;
  return !(${SAYS_MORE})([...shown, box.name, box.id, box.getAttribute('value'), byId(box, 'aria-describedby'), near.getAttribute('aria-label'), byId(near, 'aria-labelledby'), near.querySelector('legend, th, dt')?.textContent]);
})`;

/** In-page function: a press that only shows or picks something in the page: a menu, a tab, an entry of a list, a calendar. Unsure means no. */
export const PAGE_CHOICE = `(el => {
  if (!el.closest('a[href]') && el.getAttribute('aria-disabled') !== 'true' && !el.disabled && !(el.tagName === 'BUTTON' && el.type !== 'button' && (el.form || el.closest('form'))) && (${SORTS_OR_FILTERS})(el)) return true;
  if (el.closest('a[href]') || ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.getAttribute('type') === 'submit' || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
  if (el.tagName === 'BUTTON' && el.type !== 'button' && (el.form || el.closest('form'))) return false; // without a type it sends the form
  const popup = el.getAttribute('aria-haspopup');
  const shows = (!!popup && popup !== 'false') || !!el.getAttribute('aria-expanded') || el.tagName === 'SUMMARY';
  const picks = ['option', 'tab', 'combobox', 'gridcell', 'menuitemradio'].includes(el.getAttribute('role'));
  const calendar = el.tagName === 'BUTTON' && !!el.closest('[role=dialog], [role=application], [role=group]')?.querySelector('[role=grid]');
  if (!shows && !picks && !calendar) return false;
  if (Array.from(el.attributes).some(({ name, value }) => /^on/.test(name) && /submit|location|fetch|send|post/i.test(value))) return false;
  const named = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map(id => el.getRootNode().getElementById?.(id)?.textContent || '');
  const said = [el.textContent, el.getAttribute('aria-label'), el.title, el.name, el.id, el.value, ...named];
  return said.some(text => text && text.trim()) && !(${SAYS_MORE})(said);
})`;
