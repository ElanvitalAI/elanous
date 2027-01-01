import { creditPrice, type CreditPrice } from './browser-credit-price.js';
import { SAYS_WHICH } from './browser-form-choice.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Cdp } from './browser-agent-actions.js';
import { SECRET_FIELD } from './browser-secret-fields.js';
import { evaluateBeside, FIND_BROWSER_TARGET, REFERENCE_SELECTOR } from './browser-references.js';
import { browserApprovalWords } from './browser-approval-words.js';

interface PinnedField { name: string; label?: string; shown?: string; type: string; secret: boolean; value: string | string[]; checked: boolean; disabled: boolean; sent: boolean; html: string }
interface PinnedState { submits?: boolean; url: string; button: string; labels: string[]; html: string; form?: string; formAttributes: string[][]; action: string; method: string; fields: PinnedField[] }
interface Inspection { state?: string; groupText?: string; same?: boolean; sameElement?: boolean; sameFields?: boolean; samePlace?: boolean; error?: string }
interface Point { x: number; y: number }
/** Presses the pinned element for real. `point`: where the person's yes was for one spot of it. */
export type PressPinned = (point?: Point) => Promise<Record<string, unknown>>;

export interface BrowserPendingClick {
  summary: { credit?: CreditPrice; kind?: 'saved-sign-in' | 'file-upload' | 'file-download' | 'site-open' | 'box-choice' | 'account-choice' | 'tab-choice'; allowAlways?: boolean; /** One more sentence for the person, in their language: what this yes covers. */ note?: string; url: string; site: string; button: string; method?: string; /** The press itself sends the form. */ sends?: true; fields: { name: string; value: string; password: boolean; sent: boolean; label?: string; shown?: string }[]; choices?: readonly { id: string; label: string }[] };
  /** What the button itself says and where its form sends: read to tell a payment, never shown. */
  press?: { labels: string[]; action: string };
  digest: string;
  /** Only when the press sends a form: tells the same filled form again, without its password fields. */
  formDigest?: string;
  run(signal?: AbortSignal, decision?: string): Promise<Record<string, unknown>>;
  dispose(): Promise<void>;
}

/** In-page: finds where the pinned element can be pressed, and guards that spot. The yes was for this element with these words: a real press
 *  that lands on anything else, or on other words, is stopped here. Only a page that listens on its window and did so before us hears it first.
 *  The guard stays until its click or `dispose`, never by the clock: on a slow computer the press may come late. */
const AIM = `(el, key, point, facts, said, scroll) => {
  if (scroll) el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  const own = node => !!node && (node === el || el.contains(node) || node === el.control || (node.tagName === 'LABEL' && node.control === el));
  const upTo = node => { const all = []; for (let at = node; at; at = at.parentNode || at.host) all.push(at); return all; };
  const root = el.getRootNode(), view = el.ownerDocument.defaultView;
  const boxes = [el.getBoundingClientRect(), ...Array.from(el.getClientRects())];
  const spots = boxes.map(box => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 }));
  let shift = { x: 0, y: 0 }, open = () => true;
  for (let inner = view; inner !== window; inner = inner.parent) {
    const frame = inner.frameElement, box = frame.getBoundingClientRect(), before = open, at = { x: box.left + frame.clientLeft, y: box.top + frame.clientTop }, within = shift;
    open = spot => before(spot) && frame.getRootNode().elementFromPoint(spot.x + within.x + at.x, spot.y + within.y + at.y) === frame;
    shift = { x: shift.x + at.x, y: shift.y + at.y };
  }
  if (point) spots.splice(0, spots.length, { x: point.x - shift.x, y: point.y - shift.y });
  const spot = spots.find(at => upTo(root.elementFromPoint(at.x, at.y)).some(own) && open(at));
  if (!spot) return { ok: false, code: 'covered', change: 'covered' };
  const read = () => JSON.stringify([facts(), said()]);
  const approved = facts(), names = said();
  let words = read();
  const family = upTo(el), guard = { hit: null };
  const kinds = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
  const off = () => { for (const kind of kinds) view.removeEventListener(kind, on, true); };
  const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const on = event => {
    if (!event.isTrusted) return;
    const lands = event.composedPath().some(own);
    if (guard.hit === null && ['pointerdown', 'mousedown'].includes(event.type)) guard.hit = lands && el.isConnected && read() === words;
    if (!guard.hit) stop(event);
    // The page may redraw under the finger: then the click belongs to nobody, never to what came in its place.
    else if (event.type === 'click' && !lands && !family.includes(event.target)) stop(event);
    if (event.type === 'click') off();
  };
  for (const kind of kinds) view.addEventListener(kind, on, true);
  // The mouse is there now. A button may add to its own words under it («담기» → «담기 ✓»), and that is then what is pressed. What was approved
  // must still stand in them; a number, or a word that sends, pays or deletes, coming with it is another button for the person.
  const bare = text => (text || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const added = () => said().every((text, i) => {
    const now = bare(text), then = bare(names[i]);
    if (now === then) return true;
    if (!then || !now.includes(then)) return false;
    const more = now.replace(then, ' ');
    // The whole new text counts too: «확인» → «확인합니다» makes a word that the added piece alone does not show.
    const which = ${SAYS_WHICH}, before = which([then]);
    return !/\\p{N}/u.test(more) && !which([more]).length && which([now]).every(word => before.includes(word));
  });
  const still = () => {
    if (!el.isConnected || facts() !== approved || !upTo(root.elementFromPoint(spot.x, spot.y)).some(own) || !open(spot) || !added()) return false;
    words = read();
    return true;
  };
  window[key].guard = { state: guard, off, still };
  return { ok: true, x: spot.x + shift.x, y: spot.y + shift.y };
}`;

/** One document turn compares values AND node identities; the press that follows is a real one, held to that same element. */
export async function pinBrowserClick(cdp: Cdp, selector: string, typeSubmit: boolean, beforeDispatch: () => Promise<void>, locale = 'en', creditWords: readonly string[] = [], approvedInput?: (signal: AbortSignal | undefined, press: PressPinned) => Promise<Record<string, unknown>>): Promise<BrowserPendingClick> {
  const key = `__elanousConfirmation_${randomUUID().replaceAll('-', '')}`;
  const inspect = `
    const input = (${FIND_BROWSER_TARGET})(${JSON.stringify(selector)});
    const el = ${typeSubmit ? "input?.form?.querySelector('button[type=submit], input[type=submit], button:not([type])')" : 'input'};
    if (!el || el.disabled) return { error: 'button' };
    const controls = Array.from(el.form ? Object.getOwnPropertyDescriptor(window.HTMLFormElement.prototype, 'elements').get.call(el.form) : []);
    const formAttributes = el.form ? Array.from(Object.getOwnPropertyDescriptor(window.Element.prototype, 'attributes').get.call(el.form)).map(a => [a.name, a.value]) : [];
    if (controls.some(e => e.type === 'file' && e.files?.length)) return { error: 'files' };
    const text = value => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, 60);
    const box = e => ['checkbox', 'radio'].includes(e.type) || ['checkbox', 'radio', 'switch'].includes(e.getAttribute?.('role'));
    const labelOf = e => text(e.getAttribute?.('aria-label') || e.labels?.[0]?.innerText || e.getAttribute?.('placeholder'));
    // For the person: the words the page itself shows beside a field, and beside a picked option.
    const seen = e => e.type === 'radio' ? { label: text(e.closest?.('fieldset, [role=radiogroup]')?.querySelector('legend')?.textContent), shown: labelOf(e) }
      : { label: labelOf(e), shown: e.options && e.selectedOptions ? text(Array.from(e.selectedOptions).map(o => o.textContent).join(', ')) : '' };
    const fields = controls.map(e => ({ ...seen(e), name: e.name || e.id || e.getAttribute('aria-label') || e.type || e.tagName,
      type: e.type || '', secret: (${SECRET_FIELD})(e), value: e.multiple && e.options ? Array.from(e.selectedOptions).map(o => o.value) : String(e.value ?? ''),
      checked: !!e.checked, disabled: !!e.disabled, html: e.outerHTML,
      sent: !!e.name && !e.matches?.(':disabled') && !e.disabled && (!['checkbox', 'radio'].includes(e.type) || e.checked)
        && (!['button', 'submit', 'reset', 'image'].includes(e.type) || (e === el && e.type === 'submit')) }));
    const groupText = (el.closest('[role=group],fieldset') || el.parentElement)?.innerText || '';
    const named = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean).map(id => el.getRootNode?.().getElementById?.(id)?.textContent || '').join(' ').trim();
    const inside = el.querySelector?.('img[alt], [aria-label], svg title');
    const button = [el.getAttribute('aria-label'), el.innerText, ...(box(el) ? [labelOf(el), el.getAttribute('title'), text(el.parentElement?.innerText), el.name] : [el.value]), el.textContent, named, el.getAttribute('title'), inside?.getAttribute('alt') || inside?.getAttribute('aria-label') || inside?.textContent]
      .find(text => typeof text === 'string' && text.trim()) || ${JSON.stringify(selector === REFERENCE_SELECTOR ? browserApprovalWords('A button without a name', locale) : selector)};
    const state = { url: location.href, button,
      labels: [el.innerText, el.textContent, el.getAttribute('aria-label'), el.value, el.getAttribute('alt'), named, el.getAttribute('title')].filter(Boolean).map(String),
      html: el.outerHTML, form: el.form?.outerHTML, formAttributes, action: el.getAttribute('formaction') || el.form?.getAttribute('action') || '', method: el.getAttribute('formmethod') || el.form?.getAttribute('method') || '',
      submits: ${typeSubmit} || (!!el.form && ['submit', 'image'].includes(el.type)), fields };
    const held = window[${JSON.stringify(key)}];
    const sameElement = !!held && held.el.deref() === el;
    const sameFields = !!held && (held.form?.deref() ?? null) === (el.form ?? null) && held.controls.length === controls.length && controls.every((e, i) => held.controls[i].deref() === e);
    const same = sameElement && sameFields;
    // Where it stands beside its neighbours. A page that slid down as a whole did not move the button.
    const stands = () => { const a = el.getBoundingClientRect?.(), b = el.parentElement?.getBoundingClientRect?.(); return a && b ? [a.left - b.left, a.top - b.top, a.width, a.height] : []; };
    const samePlace = !held?.place || (held.parent?.deref() === el.parentElement && stands().every((n, i) => Math.abs(n - held.place[i]) <= 2));
  `;
  const evaluate = async (tail: string) => {
    const res = await cdp('Runtime.evaluate', { expression: `(() => { ${inspect} ${tail} })()`, returnByValue: true });
    if (res.exceptionDetails) throw new Error(browserApprovalWords('The action could not be verified. Nothing was clicked.', locale));
    return (res.result as { value?: Inspection } | undefined)?.value;
  };
  const initial = await evaluate(`Object.defineProperty(window, ${JSON.stringify(key)}, { configurable: true, value: { el: new WeakRef(el), form: el.form ? new WeakRef(el.form) : null, controls: controls.map(e => new WeakRef(e)), place: stands(), parent: el.parentElement ? new WeakRef(el.parentElement) : undefined } }); return { state: JSON.stringify(state), groupText };`);
  if (!initial?.state) throw new Error(browserApprovalWords('The button or attached files cannot be pinned. Nothing was clicked. Ask again.', locale));
  // Compare the text the page itself wrote: Electron hands objects back with their keys sorted, so they never match it again.
  const serialized = initial.state;
  const pinned = JSON.parse(serialized) as PinnedState;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  // Tells the same filled form again. It is kept with the job, so nothing of a password field goes into it.
  const formDigest = pinned.submits ? hash(JSON.stringify([pinned.url, pinned.action, pinned.method, pinned.button,
    pinned.fields.filter(f => !f.secret).map(f => [f.name, f.value, f.checked])])) : undefined;
  const form = { formMethod: (pinned.method || 'GET').toUpperCase(), formDigest };
  // A press that was refused sent nothing.
  const sentForm = (result: Record<string, unknown>) => formDigest && result.ok !== false ? { ...result, submitted: true, ...form } : result;
  const digest = hash(serialized);
  // The words around a button may tick (a countdown, a letter count). Only a price read from them is held.
  const credit = creditPrice(pinned.button, initial.groupText ?? '', creditWords);
  let used = false;
  const dispose = async () => { await evaluateBeside(cdp, `(() => { window[${JSON.stringify(key)}]?.guard?.off(); return delete window[${JSON.stringify(key)}]; })()`).catch(() => {}); };
  const press = async (signal: AbortSignal | undefined, point?: Point): Promise<Record<string, unknown>> => {
    const aimed = await evaluate(`if (!same || ${point ? 'false' : '!samePlace'} || JSON.stringify(state) !== ${JSON.stringify(serialized)} || !(state.button + '\\n' + groupText).includes(${JSON.stringify(credit?.price ?? '')})) return { ok: false, code: 'confirmation-changed', change: 'page-button-fields' };
      const said = () => [el.innerText, el.textContent, el.value, el.getAttribute('aria-label')];
      const facts = () => JSON.stringify([location.href, !!el.disabled, state.action, el.getAttribute('formaction') || el.form?.getAttribute('action') || '',
        (el.closest('[role=group],fieldset') || el.parentElement)?.innerText?.includes(${JSON.stringify(credit?.price ?? '')}) ?? true, controls.map(e => [e === el ? '' : e.value, !!e.checked, !!e.disabled])]);
      return (${AIM})(el, ${JSON.stringify(key)}, ${JSON.stringify(point ?? null)}, facts, said, ${!point});`) as { ok?: boolean; x?: number; y?: number } | undefined;
    if (!aimed || aimed.ok !== true || typeof aimed.x !== 'number' || typeof aimed.y !== 'number') return aimed ? { ...aimed } : { ok: false, code: 'confirmation-changed' };
    signal?.throwIfAborted();
    const at = { x: aimed.x, y: aimed.y }, button = { ...at, button: 'left', clickCount: 1 };
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    const still = await evaluateBeside(cdp, `window[${JSON.stringify(key)}]?.guard?.still()`).catch(() => undefined);
    if ((still?.result as { value?: unknown } | undefined)?.value !== true) return { ok: false, code: 'confirmation-changed', change: 'button' };
    signal?.throwIfAborted();
    try { // from here on the page may have the press: no error below says that it has not
      await cdp('Input.dispatchMouseEvent', { ...button, type: 'mousePressed' });
      const seen = await evaluateBeside(cdp, `window[${JSON.stringify(key)}]?.guard?.state`).catch(() => undefined);
      const hit = (seen?.result as { value?: { hit?: boolean | null } } | undefined)?.value?.hit;
      await cdp('Input.dispatchMouseEvent', { ...button, type: 'mouseReleased' });
      if (hit === false) return { ok: false, code: 'confirmation-changed', change: 'button' };
      if (hit !== true) return { ok: false, code: 'approval-result-unknown' };
    } catch { return { ok: false, code: 'approval-result-unknown' }; }
    return { ok: true, clicked: point ? 'position' : selector, submitted: false, x: Math.round(at.x), y: Math.round(at.y) };
  };
  const sent = (result: Record<string, unknown>) => result.code === 'approval-result-unknown' ? { ...result, ...(formDigest ? form : {}) } : sentForm(result);
  return {
    digest,
    ...(formDigest ? { formDigest } : {}),
    press: { labels: pinned.labels, action: pinned.action },
    summary: {
      ...(credit ? { credit } : {}),
      ...(pinned.submits ? { sends: true as const } : {}),
      url: pinned.url, site: new URL(pinned.url).host, button: pinned.button, method: pinned.method || 'GET',
      // Buttons that are not sent say nothing about what is submitted.
      fields: pinned.fields.filter(f => f.sent || !['button', 'submit', 'reset', 'image'].includes(f.type)).map(f => ({ name: f.name, password: f.secret, sent: f.sent, ...(f.label ? { label: f.label } : {}), ...(f.shown && !f.secret ? { shown: f.shown } : {}),
        value: f.secret ? (f.value ? 'Filled' : 'Empty') : Array.isArray(f.value) ? f.value.join('\n') : f.value })),
    },
    dispose,
    async run(signal) {
      if (used) return { ok: false, code: 'card-closed', change: 'closed' };
      used = true;
      try {
        signal?.throwIfAborted();
        await beforeDispatch();
        signal?.throwIfAborted();
        const current = await evaluate('return { state: JSON.stringify(state), groupText, same, sameElement, sameFields, samePlace };');
        if (!current?.state || !current.same || hash(current.state) !== digest) {
          const state = current?.state ? JSON.parse(current.state) as PinnedState : undefined;
          const change = !state || state.url !== pinned.url || state.action !== pinned.action || state.method !== pinned.method || state.form !== pinned.form ? 'page'
            : !current?.sameElement || state.html !== pinned.html ? 'button' : 'fields';
          return { ok: false, code: 'confirmation-changed', change };
        }
        if (credit && creditPrice(pinned.button, current.groupText ?? '', creditWords)?.price !== credit.price) return { ok: false, code: 'confirmation-changed', change: 'page' };
        signal?.throwIfAborted();
        if (approvedInput) return sent(await approvedInput(signal, point => press(signal, point)));
        if (!typeSubmit) return sent(current.samePlace === false ? { ok: false, code: 'confirmation-changed', change: 'button' } : await press(signal));
        // Sending a form after typing: the page may show no button at all, so its own send runs in the turn that compared it.
        let result: Inspection | undefined;
        try { result = await evaluate(`if (!same || JSON.stringify(state) !== ${JSON.stringify(serialized)} || !(state.button + '\\n' + groupText).includes(${JSON.stringify(credit?.price ?? '')})) return { ok: false, code: 'confirmation-changed', change: 'page-button-fields' };
          delete window[${JSON.stringify(key)}];
          window.HTMLElement.prototype.click.call(el);
          return { ok: true, clicked: ${JSON.stringify(selector)}, submitted: ${typeSubmit} };`); } catch { /* the page had the click already: it may have run */ }
        return result ? sentForm({ ...result }) : { ok: false, code: 'approval-result-unknown', ...(formDigest ? form : {}) };
      } finally { await dispose(); }
    },
  };
}
