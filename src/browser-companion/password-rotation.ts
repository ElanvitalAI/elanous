// Values travel only from the vault to the isolated page world. Receipts contain slot IDs, never values.
import { BrowserActionError, type Cdp } from '../browser-shared/browser-agent-actions.js';
import { isolatedWorld, SAFE_FORM, FILL_FIELD_FUNCTION, SUBMIT_FORM_FUNCTION, type SiteVault } from '../browser-shared/site-credentials.js';

const fields = `const form = this.form;
  if (!form || !this.isConnected || !${SAFE_FORM}(this)) return false;
  const passwords = Array.from(form.querySelectorAll('input[type=password]'));
  const role = el => (el.autocomplete || '').toLowerCase().split(/\\s+/);
  const fresh = passwords.filter(el => role(el).includes('new-password'));
  const current = passwords.filter(el => role(el).includes('current-password'));
  if (!fresh.includes(this) || fresh.length < 1 || fresh.length > 2 || current.length > 1 ||
      fresh.length + current.length !== passwords.length ||
      passwords.some(el => el.disabled || el.readOnly || !${SAFE_FORM}(el))) return false;`;
const CHECK = `function () { ${fields} return this.ownerDocument.location.hostname.toLowerCase(); }`;
const LIMIT = `function () { ${fields}
  const limits = fresh.map(el => el.maxLength).filter(n => n >= 0);
  return limits.length ? Math.min(...limits) : null;
}`;
const FILL = `function (previous, next) { ${fields}
  if (fresh.some(el => el.maxLength >= 0 && next.length > el.maxLength)) return false;
  const fill = ${FILL_FIELD_FUNCTION};
  for (const el of current) if (!fill.call(el, previous, true)) return false;
  for (const el of fresh) if (!fill.call(el, next, true)) return false;
  return fresh.every(el => el.value === next) && current.every(el => el.value === previous);
}`;

/** The person decides: a page can look successful after a refusal, so no page state counts as acceptance. */
export async function settlePasswordRotation(host: string, vault: SiteVault, ask: () => Promise<'accepted' | 'rejected' | 'unknown'>, account?: string) {
  if (!vault.settleRotation) throw new BrowserActionError('no-credential', 'This vault cannot rotate passwords.');
  const answer = await ask();
  if (answer === 'unknown') {
    return { filled: [], host, submitted: false, rotation: 'pending' as const,
      notice: `The password change for ${host} is not confirmed. The saved sign-in still has the old password, and the vault keeps both. Call this tool again with rotate when the person knows.` };
  }
  const { revision, outcome } = await vault.settleRotation(host, answer === 'accepted', account);
  const saved = { accepted: 'The saved sign-in now has the new password.', rejected: 'The saved sign-in keeps the old password.',
    'kept-other': 'The saved password was changed elsewhere meanwhile and was left as it is.' }[outcome];
  return { filled: [], host, submitted: false, rotation: outcome, revision,
    notice: `${saved} Vault slot ${revision} keeps both passwords of this change.` };
}

export async function rotatePassword(cdp: Cdp, host: string, vault: SiteVault, ask: () => Promise<boolean>, submit: boolean, account?: string) {
  if (!vault.rotate) throw new BrowserActionError('no-credential', 'This vault cannot rotate passwords.');
  const contextId = await isolatedWorld(cdp, 'elanous-password-rotation');
  const found = await cdp('Runtime.evaluate', { contextId, returnByValue: false,
    expression: `Array.from(document.querySelectorAll('input[type=password]')).find(el => (el.autocomplete || '').toLowerCase().split(/\\s+/).includes('new-password')) || null` });
  const objectId = (found.result as { objectId?: string })?.objectId;
  if (!objectId) throw new BrowserActionError('not-found', 'No new-password field. Hand this step to the person.');
  const call = async (functionDeclaration: string, values: string[] = []) => {
    const result = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true,
      arguments: values.map(value => ({ value })) });
    return (result.result as { value?: unknown })?.value;
  };
  try {
    if (await call(CHECK) !== host) throw new BrowserActionError('refused', 'The password-change form is ambiguous or unsafe.');
    if (!await ask()) throw new BrowserActionError('consent-denied', 'Password rotation was not approved.');
    // Consent may have navigated or replaced the form. Recheck before touching the vault.
    if (await call(CHECK) !== host) throw new BrowserActionError('refused', 'The password-change form changed. Ask again.');
    const most = await call(LIMIT);
    if (most !== null && (typeof most !== 'number' || !Number.isSafeInteger(most) || most < 0)) {
      throw new BrowserActionError('refused', 'The password-change form limit could not be read.');
    }
    let submitted = false;
    const revision = await vault.rotate(host, async (previous, next) => {
      if (await call(FILL, [previous, next]) !== true) throw new Error('fill failed');
      if (submit) {
        if (await call(SUBMIT_FORM_FUNCTION) !== true) throw new Error('submit failed');
        submitted = true;
      }
    }, account, most);
    return { filled: ['new-password'], host, revision, submitted,
      notice: `${submitted ? 'The new password was submitted' : 'The new password was filled but not submitted'}. The saved sign-in still has the old password, and the vault keeps both. ` +
        `When the site shows a result, call this tool again with rotate on a ${host} page: Elanous asks the person whether the site accepted it.` };
  } finally {
    void cdp('Runtime.releaseObject', { objectId }).catch(() => undefined);
  }
}
