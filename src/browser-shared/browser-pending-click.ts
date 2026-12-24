import { creditPrice, type CreditPrice } from './browser-credit-price.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Cdp } from './browser-agent-actions.js';
import { FIND_BROWSER_TARGET } from './browser-references.js';
import { browserApprovalWords } from './browser-approval-words.js';

interface PinnedField { name: string; type: string; value: string | string[]; checked: boolean; disabled: boolean; sent: boolean; html: string }
interface PinnedState { url: string; button: string; labels: string[]; html: string; form?: string; formAttributes: string[][]; action: string; method: string; fields: PinnedField[] }
interface Inspection { state?: string; groupText?: string; same?: boolean; sameElement?: boolean; sameFields?: boolean; error?: string }

export interface BrowserPendingClick {
  summary: { credit?: CreditPrice; kind?: 'saved-sign-in' | 'file-upload' | 'file-download'; url: string; site: string; button: string; fields: { name: string; value: string; password: boolean; sent: boolean }[] };
  /** What the button itself says and where its form sends: read to tell a payment, never shown. */
  press?: { labels: string[]; action: string };
  digest: string;
  run(signal?: AbortSignal, decision?: string): Promise<Record<string, unknown>>;
  dispose(): Promise<void>;
}

/** One document turn compares values AND node identities, then clicks synchronously. */
export async function pinBrowserClick(cdp: Cdp, selector: string, typeSubmit: boolean, beforeDispatch: () => Promise<void>, locale = 'en', creditWords: readonly string[] = [], approvedInput?: (signal?: AbortSignal) => Promise<Record<string, unknown>>): Promise<BrowserPendingClick> {
  const key = `__elanousConfirmation_${randomUUID().replaceAll('-', '')}`;
  const inspect = `
    const input = (${FIND_BROWSER_TARGET})(${JSON.stringify(selector)});
    const el = ${typeSubmit ? "input?.form?.querySelector('button[type=submit], input[type=submit], button:not([type])')" : 'input'};
    if (!el || el.disabled) return { error: 'button' };
    const controls = Array.from(el.form ? Object.getOwnPropertyDescriptor(window.HTMLFormElement.prototype, 'elements').get.call(el.form) : []);
    const formAttributes = el.form ? Array.from(Object.getOwnPropertyDescriptor(window.Element.prototype, 'attributes').get.call(el.form)).map(a => [a.name, a.value]) : [];
    if (controls.some(e => e.type === 'file' && e.files?.length)) return { error: 'files' };
    const fields = controls.map(e => ({ name: e.name || e.id || e.getAttribute('aria-label') || e.type || e.tagName,
      type: e.type || '', value: e.multiple && e.options ? Array.from(e.selectedOptions).map(o => o.value) : String(e.value ?? ''),
      checked: !!e.checked, disabled: !!e.disabled, html: e.outerHTML,
      sent: !!e.name && !e.matches?.(':disabled') && !e.disabled && (!['checkbox', 'radio'].includes(e.type) || e.checked)
        && (!['button', 'submit', 'reset', 'image'].includes(e.type) || (e === el && e.type === 'submit')) }));
    const groupText = (el.closest('[role=group],fieldset') || el.parentElement)?.innerText || '';
    const state = { url: location.href, button: el.getAttribute('aria-label') || el.innerText || el.value || el.textContent || ${JSON.stringify(selector)},
      labels: [el.innerText, el.textContent, el.getAttribute('aria-label'), el.value, el.getAttribute('alt')].filter(Boolean).map(String),
      html: el.outerHTML, form: el.form?.outerHTML, formAttributes, action: el.getAttribute('formaction') || el.form?.getAttribute('action') || '', method: el.form?.getAttribute('method') || '', fields };
    const held = window[${JSON.stringify(key)}];
    const sameElement = !!held && held.el.deref() === el;
    const sameFields = !!held && (held.form?.deref() ?? null) === (el.form ?? null) && held.controls.length === controls.length && controls.every((e, i) => held.controls[i].deref() === e);
    const same = sameElement && sameFields;
  `;
  const evaluate = async (tail: string) => {
    const res = await cdp('Runtime.evaluate', { expression: `(() => { ${inspect} ${tail} })()`, returnByValue: true });
    if (res.exceptionDetails) throw new Error(browserApprovalWords('The action could not be verified. Nothing was clicked.', locale));
    return (res.result as { value?: Inspection } | undefined)?.value;
  };
  const initial = await evaluate(`Object.defineProperty(window, ${JSON.stringify(key)}, { configurable: true, value: { el: new WeakRef(el), form: el.form ? new WeakRef(el.form) : null, controls: controls.map(e => new WeakRef(e)) } }); return { state: JSON.stringify(state), groupText };`);
  if (!initial?.state) throw new Error(browserApprovalWords('The button or attached files cannot be pinned. Nothing was clicked. Ask again.', locale));
  // Compare the text the page itself wrote: Electron hands objects back with their keys sorted, so they never match it again.
  const serialized = initial.state;
  const pinned = JSON.parse(serialized) as PinnedState;
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  const digest = hash(serialized);
  // The words around a button may tick (a countdown, a letter count). Only a price read from them is held.
  const credit = creditPrice(pinned.button, initial.groupText ?? '', creditWords);
  let used = false;
  const dispose = async () => { await cdp('Runtime.evaluate', { expression: `delete window[${JSON.stringify(key)}]`, returnByValue: true }).catch(() => {}); };
  return {
    digest,
    press: { labels: pinned.labels, action: pinned.action },
    summary: {
      ...(credit ? { credit } : {}),
      url: pinned.url, site: new URL(pinned.url).host, button: pinned.button,
      // Buttons that are not sent say nothing about what is submitted.
      fields: pinned.fields.filter(f => f.sent || !['button', 'submit', 'reset', 'image'].includes(f.type)).map(f => ({ name: f.name, password: f.type === 'password', sent: f.sent,
        value: f.type === 'password' ? (f.value ? 'Filled' : 'Empty') : Array.isArray(f.value) ? f.value.join('\n') : f.value })),
    },
    dispose,
    async run(signal) {
      if (used) return { ok: false, code: 'card-closed', change: 'closed' };
      used = true;
      try {
        signal?.throwIfAborted();
        await beforeDispatch();
        signal?.throwIfAborted();
        const current = await evaluate('return { state: JSON.stringify(state), groupText, same, sameElement, sameFields };');
        if (!current?.state || !current.same || hash(current.state) !== digest) {
          const state = current?.state ? JSON.parse(current.state) as PinnedState : undefined;
          const change = !state || state.url !== pinned.url || state.action !== pinned.action || state.method !== pinned.method || state.form !== pinned.form ? 'page'
            : !current?.sameElement || state.html !== pinned.html ? 'button' : 'fields';
          return { ok: false, code: 'confirmation-changed', change };
        }
        if (credit && creditPrice(pinned.button, current.groupText ?? '', creditWords)?.price !== credit.price) return { ok: false, code: 'confirmation-changed', change: 'page' };
        signal?.throwIfAborted();
        // No await between the final comparison and native activation in the page.
        if (approvedInput) return await approvedInput(signal);
        let result: Inspection | undefined;
        try { result = await evaluate(`if (!same || JSON.stringify(state) !== ${JSON.stringify(serialized)} || !(state.button + '\\n' + groupText).includes(${JSON.stringify(credit?.price ?? '')})) return { ok: false, code: 'confirmation-changed', change: 'page-button-fields' };
          delete window[${JSON.stringify(key)}];
          window.HTMLElement.prototype.click.call(el);
          return { ok: true, clicked: ${JSON.stringify(selector)}, submitted: ${typeSubmit} };`); } catch { /* the page had the click already: it may have run */ }
        return result ? { ...result } : { ok: false, code: 'approval-result-unknown' };
      } finally { await dispose(); }
    },
  };
}
