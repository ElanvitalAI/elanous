import { beginSecretEntry, type SecretEntryPort } from '../security/vault-sidechannel.js';
import { createHash } from 'node:crypto';
// BROWSER-SECRET-INJECT (0.4.5) ⊕ ELANOUS-BROWSER-EXT-ACCOUNT (0.4.6) — the pure rules of «fill my saved sign-in», shared by the
// desktop browser (apps/desktop/src/browser-site-credentials.ts re-exports these) and the companion hub in the person's own
// browser (src/browser-companion/hub.ts). Vault ids site:<host>:username / site:<host>:password, with -<tag> on account-scoped
// ids · https only (http only for
// listed local hosts) · per-site consent (Allow once · Always allow · Don't allow — «Always» kept in a 0600 file) · the page-side
// functions that set values from an isolated JS world and return only booleans. Values never reach the agent, a log or a snapshot.
// No Electron and no vault backend here: each body brings its own vault (desktop = `elanous secret site` pipe · hub = in-process).

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BrowserActionError, type Cdp } from './browser-agent-actions.js';
import { REMEMBER_SECRETS } from './browser-secret-fields.js';

export interface SiteCredential { username?: string; password?: string }

/** Stable, non-secret suffix for an account-scoped site key. */
export function siteAccountTag(host: string, account: string): string {
  const h = host.trim().toLowerCase();
  const a = account.trim().normalize('NFC').toLowerCase();
  return createHash('sha256').update(`elanous-site-account@1\0${h}\0${a}`).digest('hex').slice(0, 16);
}

/** The vault seam. `has` answers from secret ids only (no value is read); `read` is called after consent, right before filling. */
export interface SiteVault {
  has(host: string, account?: string): Promise<{ username: boolean; password: boolean; pendingRotation?: true; legacy?: boolean }>;
  read(host: string, account?: string): Promise<SiteCredential>;
  /** Account labels only; values never leave the vault process. */
  listAccounts?(host: string): Promise<string[]>;
  /** Accounts whose sign-up nobody saw succeed. Never used without the person. */
  unconfirmed?(host: string): Promise<string[]>;
  /** A page showed that the account exists: the mark goes, the sign-in stays. */
  confirmSignUp?(host: string, account: string): Promise<void>;
  /** Whose vault this is, as recorded; nothing while no owner is recorded. */
  vaultKind?(host: string): Promise<'personal' | 'company' | undefined>;
  /** Metadata only; pending values remain in the vault. */
  listPendingRotations?(): Promise<Array<{ site: string; since: string; account?: string }>>;
  /** Hands a generated password to `inject`. The saved sign-in keeps the old password until `settleRotation` says the site took it. */
  rotate?(host: string, inject: (previous: string, next: string) => Promise<void>, account?: string, most?: number | null): Promise<string>;
  /** The person's answer for the pending change. `kept-other` = the saved password was changed elsewhere meanwhile and stays. */
  settleRotation?(host: string, accepted: boolean, account?: string): Promise<{ revision: string; outcome: 'accepted' | 'rejected' | 'kept-other' }>;
}

export interface CredentialRules {
  readonly idPrefix: string;
  readonly usernameSuffix: string;
  readonly passwordSuffix: string;
  readonly totpSuffix?: string;
  /** Hosts where plain http is allowed (local dev servers). Everywhere else only https. */
  readonly httpHosts: readonly string[];
}

/** Vault ids for a host: site:<host>:username / site:<host>:password (lower-case host, no port), with -<tag> for an account. */
export function credentialIds(host: string, rules: CredentialRules, account?: string): { username: string; password: string } {
  const h = host.toLowerCase();
  const normalized = account === undefined ? '' : account.trim().normalize('NFC').toLowerCase();
  const tag = normalized ? `-${siteAccountTag(h, normalized)}` : '';
  const username = `${rules.idPrefix}${h}${rules.usernameSuffix}${tag}`;
  const password = `${rules.idPrefix}${h}${rules.passwordSuffix}${tag}`;
  if (tag && (username.length > 128 || password.length > 128)) throw new Error('saved sign-in name is too long');
  return { username, password };
}

/** Beside an account's sign-in: it was made for a sign-up, and nobody saw yet that the site took it. The entry itself is the mark. */
export const signUpMarkId = (usernameId: string): string | undefined => /:username-[0-9a-f]{16}$/.test(usernameId) ? usernameId.replace(/:username(-[0-9a-f]{16})$/, ':signup$1') : undefined;
const SIGN_UP_MARK = /^(site:[a-z0-9][a-z0-9.-]{0,252}):signup(-[0-9a-f]{16})$/;
/** The username id that a mark belongs to; nothing for any other id. */
export const signUpMarkOf = (id: string): string | undefined => { const mark = SIGN_UP_MARK.exec(id); return mark ? `${mark[1]}:username${mark[2]}` : undefined; };

export interface SiteCredentialIdSelection { primary: { username: string; password: string }; secondary?: { username: string; password: string } }
export async function selectSiteCredentialIds(
  host: string,
  rules: CredentialRules,
  account: string | undefined,
  username: string | undefined,
  get: (id: string) => Promise<string | undefined>,
  list: () => Promise<string[]>,
): Promise<SiteCredentialIdSelection> {
  const legacy = credentialIds(host, rules);
  const target = account ?? username;
  if (!target) return { primary: legacy };
  const tagged = credentialIds(host, rules, target);
  const present = new Set(await list());
  const taggedWhole = present.has(tagged.username) && present.has(tagged.password);
  const [legacyUsername, legacyPassword] = await Promise.all([get(legacy.username), get(legacy.password)]);
  const legacyMatches = typeof legacyUsername === 'string' && !!legacyUsername && typeof legacyPassword === 'string' && !!legacyPassword && siteAccountTag(host, legacyUsername) === siteAccountTag(host, target);
  if (taggedWhole) return { primary: tagged, ...(legacyMatches ? { secondary: legacy } : {}) };
  if (legacyMatches) return { primary: legacy };
  return { primary: tagged };
}

/** The account-scoped TOTP id. Legacy callers keep using the untagged id. */
export function totpCredentialId(host: string, rules: { readonly idPrefix: string; readonly totpSuffix?: string }, account?: string): string {
  if (!rules.totpSuffix) throw new Error('desktop-browser policy: totp_suffix missing');
  const h = host.toLowerCase();
  const normalized = account === undefined ? '' : account.trim().normalize('NFC').toLowerCase();
  const tag = normalized ? `-${siteAccountTag(h, normalized)}` : '';
  const id = `${rules.idPrefix}${h}${rules.totpSuffix}${tag}`;
  if (tag && id.length > 128) throw new Error('saved sign-in name is too long');
  return id;
}

/** Which vault host a page may receive credentials for — the page's own hostname, https only (http for listed local hosts). */
export function credentialHostFor(pageUrl: string, rules: CredentialRules): { host: string } | { refused: string } {
  let url: URL;
  try { url = new URL(pageUrl); } catch { return { refused: 'the page has no address' }; }
  const host = url.hostname.toLowerCase();
  if (!/^[a-z0-9.-]+$/.test(host) || host === '') return { refused: `no saved sign-in can be used on ${url.protocol}// pages` };
  if (url.protocol === 'https:') return { host };
  if (url.protocol === 'http:' && rules.httpHosts.includes(host)) return { host };
  return { refused: `saved sign-ins are only filled over https (this page is ${url.protocol.replace(/:$/, '')})` };
}

export type ConsentAnswer = 'once' | 'always' | 'deny';

interface ConsentFile { version: 1; sites: Record<string, { decision: 'allow'; at: string }> }

/** Per-site consent: «Always allow» is stored (0600 ledger), «Don't allow» lasts for this app session. */
export class SiteConsent {
  private readonly deniedThisSession = new Set<string>();

  constructor(private readonly path: string, private readonly now: () => Date = () => new Date()) {}

  private read(): ConsentFile {
    if (!existsSync(this.path)) return { version: 1, sites: {} };
    try {
      const raw = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<ConsentFile>;
      if (raw.version !== 1 || !raw.sites || typeof raw.sites !== 'object') return { version: 1, sites: {} };
      return { version: 1, sites: raw.sites };
    } catch {
      // A damaged ledger means «ask again», never «allowed».
      return { version: 1, sites: {} };
    }
  }

  decision(host: string): 'allow' | 'deny' | 'ask' {
    if (this.deniedThisSession.has(host)) return 'deny';
    return this.read().sites[host]?.decision === 'allow' ? 'allow' : 'ask';
  }

  record(host: string, answer: ConsentAnswer): void {
    if (answer === 'deny') { this.deniedThisSession.add(host); return; }
    if (answer !== 'always') return;
    const file = this.read();
    file.sites[host] = { decision: 'allow', at: this.now().toISOString() };
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  revoke(host: string): void {
    const file = this.read();
    if (!file.sites[host]) return;
    delete file.sites[host];
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

/** Which fields a consent question names (product UI text — English). */
export function savedSignInWhat(fields: { username: boolean; password: boolean }): string {
  return fields.username && fields.password ? 'username and password' : fields.password ? 'password' : 'username';
}

/* ── page side (run in an isolated JS world: page scripts cannot patch what these functions call) ── */

/** Expression → the password field (or null): the given selector, else the first visible password input, also inside
 *  same-origin frames. */
export function passwordFieldExpression(selector: string | undefined): string {
  return `(() => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const docs = [document];
    for (let i = 0; i < docs.length && i < 20; i++) for (const f of docs[i].querySelectorAll('iframe, frame')) { try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) {} }
    for (const d of docs) {
      const found = ${selector ? `d.querySelector(${JSON.stringify(selector)})` : `Array.from(d.querySelectorAll('input[type=password]')).find(visible)`};
      if (found && found.matches('input[type=password]')) return found;
    }
    return null;
  })()`;
}

/** Expression → the name field of a sign-in that asks for the password on the next page (or null). Only on a page without a
 *  password field that says it is a sign-in, and never the mail field of a newsletter, a search or a sign-up. */
export function nameFirstFieldExpression(rules: { readonly words: readonly string[]; readonly otherButtons: readonly string[] }, selector?: string): string {
  return `(() => {
    const words = ${JSON.stringify(rules.words)}, others = ${JSON.stringify(rules.otherButtons)};
    const says = (text, list) => { const t = String(text || '').toLowerCase().replace(/\\s+/g, ' '); return list.some((word) => t.includes(word)); };
    const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    const shown = Array.from(document.querySelectorAll('input')).filter(visible);
    if (shown.some((el) => el.type === 'password')) return null;
    if (shown.some((el) => /one-time-code/i.test(el.autocomplete || ''))) return null;
    const page = says(location.pathname, words) || says(document.title, words) || Array.from(document.querySelectorAll('h1, h2, [role=heading]')).filter(visible).some((el) => says(el.textContent, words));
    const buttonOf = (form) => { const b = form && Array.from(form.querySelectorAll('button:not([type=button]):not([type=reset]), input[type=submit]')).find(visible); return b ? [b.innerText || b.textContent, b.value, b.getAttribute('aria-label')].filter(Boolean).join(' ') : ''; };
    const known = (el) => /(?:^|\\s)(?:username|email)(?:\\s|$)/i.test(el.autocomplete || '') || el.type === 'email' || /^(?:user(?:name|id|_id)?|login(?:id|name|fmt|_id)?|id|email|identifier|account)$/i.test(el.name || el.id || '');
    const fits = (el) => {
      if (el.disabled || el.readOnly || !['text', 'email', 'tel'].includes(el.type) || !known(el)) return false;
      const button = buttonOf(el.form);
      if (says(button, others) && !says(button, words)) return false;
      if (el.form && shown.filter((other) => other.form === el.form && ['text', 'email', 'tel', 'date', 'number'].includes(other.type)).length > 1) return false;
      return page || says(button, words) || (!!el.form && says(el.form.getAttribute('aria-label') || el.form.id || el.form.getAttribute('name'), words));
    };
    ${selector ? `const named = document.querySelector(${JSON.stringify(selector)}); return named && shown.includes(named) && fits(named) ? named : null;`
    : `const found = shown.filter(fits), own = found.filter((el) => /username/i.test(el.autocomplete || ''));
    return found.length === 1 ? found[0] : own.length === 1 ? own[0] : null;`}
  })()`;
}

/** Function on the password field → the username field: the given selector (same document), else the closest visible
 *  text/email/tel input before it in its form (or document). */
export function usernameFieldFunction(selector: string | undefined): string {
  return `function () {
    const doc = this.ownerDocument;
    ${selector ? `return doc.querySelector(${JSON.stringify(selector)});` : ''}
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const scope = this.form || doc;
    const inputs = Array.from(scope.querySelectorAll('input')).filter((el) => visible(el) && (el.autocomplete === 'username' || ['text', 'email', 'tel', ''].includes((el.getAttribute('type') || '').toLowerCase())));
    const before = inputs.filter((el) => el.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING);
    return before.length ? before[before.length - 1] : null;
  }`;
}

// Use the native getter: named controls can shadow form.action. Recheck at
// submission because input/change listeners can rewrite the destination.
export const SAFE_FORM = `(field => {
  if (field.ownerDocument.location.origin !== location.origin) return false;
  const form = field.form;
  if (!form) return true;
  const w = field.ownerDocument.defaultView;
  if (!w) return false;
  const action = Object.getOwnPropertyDescriptor(w.HTMLFormElement.prototype, 'action').get.call(form);
  // Explicit GET/dialog puts credentials into the URL or non-POST flow; omitted method is allowed
  // only for SPA handlers that preventDefault() and submit via JS (enforced on fill/submit).
  const hasMethod = w.Element.prototype.hasAttribute.call(form, 'method');
  const method = Object.getOwnPropertyDescriptor(w.HTMLFormElement.prototype, 'method').get.call(form).toLowerCase();
  if (hasMethod && method !== 'post') return false;
  try {
    const url = new URL(action, field.ownerDocument.baseURI);
    return /^https?:$/.test(url.protocol) && url.origin === location.origin && !url.username && !url.password;
  } catch { return false; }
})`;

/** Function on a field: its document's hostname (read from the isolated world — not spoofable by the page). */
export const FIELD_HOST_FUNCTION = `function () { return ${SAFE_FORM}(this) ? this.ownerDocument.location.hostname.toLowerCase() : null; }`;

/** Function on a field: set the value the way a person typing would look to React/Vue/Angular (native setter + input/change),
 *  without moving focus. Returns only whether the value stuck — never the value. */
export const FILL_FIELD_FUNCTION = `function (value, password) {
  if (password && this.type !== 'password') return false;
  if (!${SAFE_FORM}(this)) return false;
  // The field may live in a same-origin iframe: use its own realm's prototypes (instanceof is per realm).
  const W = (this.ownerDocument && this.ownerDocument.defaultView) || window;
  if (!(this instanceof W.HTMLInputElement) && !(this instanceof W.HTMLTextAreaElement)) return false;
  const proto = this instanceof W.HTMLTextAreaElement ? W.HTMLTextAreaElement.prototype : W.HTMLInputElement.prototype;
  this.setAttribute('data-elanous-credential', '');
  this.style.setProperty('-webkit-text-security', 'disc', 'important');
  if (password && this.form && !W.__elanousGetFormGuard) {
    W.__elanousGetFormGuard = true;
    W.addEventListener('submit', (e) => {
      if (W.__elanousSubmitting) return;
      const targetForm = e.target;
      if (!(targetForm instanceof W.HTMLFormElement)) return;
      if (!targetForm.querySelector('[data-elanous-credential]')) return;
      const formMethod = Object.getOwnPropertyDescriptor(W.HTMLFormElement.prototype, 'method').get.call(targetForm).toLowerCase();
      const submitterMethod = e.submitter && typeof e.submitter.getAttribute === 'function' ? e.submitter.getAttribute('formmethod') : null;
      if ((submitterMethod || formMethod).toLowerCase() !== 'post' && !e.defaultPrevented) e.preventDefault();
    });
  }
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(this, value);
  this.dispatchEvent(new Event('input', { bubbles: true }));
  this.dispatchEvent(new Event('change', { bubbles: true }));
  return Object.getOwnPropertyDescriptor(proto, 'value').get.call(this).length === value.length;
}`;

/** Function on the password field: submit its form like the person pressing the form's button. */
export const SUBMIT_FORM_FUNCTION = `function () {
  const form = this.form;
  if (!form || !${SAFE_FORM}(this)) return false;
  const w = this.ownerDocument.defaultView || window;
  const method = Object.getOwnPropertyDescriptor(w.HTMLFormElement.prototype, 'method').get.call(form).toLowerCase();
  if (method === 'post') {
    if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.submit();
    return true;
  }
  // Omitted method defaults to GET: only allow SPA submit handlers that preventDefault()
  // and send the request via JS; block native GET submission so secrets never enter the URL.
  if (typeof form.requestSubmit !== 'function') return false;
  let prevented = false;
  const guard = (e) => {
    if (e.target !== form) return;
    prevented = e.defaultPrevented;
    if (!prevented) e.preventDefault();
  };
  const target = form.isConnected ? w : form;
  target.addEventListener('submit', guard);
  w.__elanousSubmitting = true;
  try {
    form.requestSubmit();
  } finally {
    w.__elanousSubmitting = false;
    target.removeEventListener('submit', guard);
  }
  return prevented;
}`;

/** Run before every agent evaluate in its isolated world: password inputs read as empty there — in the page and in every
 *  same-origin frame (each frame is its own realm with its own prototypes). The page's own world is untouched.
 *  ELANOUS-BROWSER-OTP-AUTOFILL — a verification code the app filled for the agent (marked data-elanous-otp) reads as empty too. */
export const MASK_PASSWORD_VALUES = `(() => { ${REMEMBER_SECRETS}
  const mask = (w) => {
    if (!w || w.__elanousMasked) return;
    w.__elanousMasked = true;
    const d = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
    Object.defineProperty(w.HTMLInputElement.prototype, 'value', {
      configurable: false,
      enumerable: d.enumerable,
      get() { return seen.has(this) || this.hasAttribute('data-elanous-credential') || this.type === 'password' || this.hasAttribute('data-elanous-otp') ? '' : d.get.call(this); },
      set(v) { d.set.call(this, v); },
    });
  };
  const wins = [window];
  for (let i = 0; i < wins.length && i < 20; i++) {
    mask(wins[i]);
    for (let j = 0; j < wins[i].frames.length; j++) { try { if (wins[i].frames[j].document) wins.push(wins[i].frames[j]); } catch (e) {} }
  }
  return true;
})()`;

/* ── the fill itself over CDP (the companion hub runs it; the desktop pane keeps its own copy wired to its hand-off) ── */

/** An isolated JS world in the tab's main frame: page scripts cannot patch what runs there. */
export async function isolatedWorld(cdp: Cdp, worldName: string): Promise<number> {
  const tree = await cdp('Page.getFrameTree');
  const frameId = (tree.frameTree as { frame?: { id?: string } } | undefined)?.frame?.id;
  if (!frameId) throw new BrowserActionError('bad-request', 'the page has no main frame yet');
  const world = await cdp('Page.createIsolatedWorld', { frameId, worldName, grantUniveralAccess: false });
  if (typeof world.executionContextId !== 'number') throw new BrowserActionError('eval-error', 'could not open an isolated world');
  return world.executionContextId;
}

export interface FillSignInRequest {
  sidechannel?: SecretEntryPort;
  host: string;
  vault: SiteVault;
  /** Which of the two the vault holds (from `vault.has` — no value read yet). */
  present: { username: boolean; password: boolean };
  usernameSelector?: string;
  passwordSelector?: string;
  submit?: boolean;
  /** Ask the person (after the fields are found, before any value is read). true = allowed. */
  ask(fields: { username: boolean; password: boolean }): Promise<boolean>;
}

/** Find the password (and username) field from an isolated world, check it belongs to `host`, ask, then read the vault and set
 *  the values. Values live only inside this call: vault → CDP argument → page field. Only field names come back. */
export async function fillSavedSignIn(cdp: Cdp, req: FillSignInRequest): Promise<{ fields: Array<'username' | 'password'>; submitted: boolean }> {
  let endSecret: (() => void) | undefined;
  const ctx = await isolatedWorld(cdp, 'elanous-fill');
  const pw = await cdp('Runtime.evaluate', { expression: passwordFieldExpression(req.passwordSelector), contextId: ctx, returnByValue: false });
  const pwResult = pw.result as { objectId?: string; subtype?: string } | undefined;
  if (!pwResult?.objectId || pwResult.subtype === 'null') throw new BrowserActionError('not-found', 'no password field on this page');
  const pwId = pwResult.objectId;
  const objects = [pwId];
  const call = (objectId: string, functionDeclaration: string, values?: unknown[]) =>
    cdp('Runtime.callFunctionOn', { objectId, functionDeclaration, returnByValue: true, ...(values ? { arguments: values.map((value) => ({ value })) } : {}) });
  const valueOf = (res: Record<string, unknown>) => (res.result as { value?: unknown } | undefined)?.value;
  try {
    if (valueOf(await call(pwId, FIELD_HOST_FUNCTION)) !== req.host) throw new BrowserActionError('refused', 'the field or form destination is outside the page origin; hand the tab to the person');
    const user = await cdp('Runtime.callFunctionOn', { objectId: pwId, functionDeclaration: usernameFieldFunction(req.usernameSelector), returnByValue: false });
    const userResult = user.result as { objectId?: string; subtype?: string } | undefined;
    const userId = userResult?.objectId && userResult.subtype !== 'null' ? userResult.objectId : undefined;
    if (userId) objects.push(userId);
    if (!(await req.ask({ username: req.present.username && userId !== undefined, password: true }))) {
      throw new BrowserActionError('consent-denied', `the person did not allow the saved sign-in for ${req.host}`);
    }
    endSecret = await beginSecretEntry(req.sidechannel).catch(() => { throw new BrowserActionError('consent-denied', 'Secret entry paused. Confirm the capture warning to continue.'); });
    const fields: Array<'username' | 'password'> = [];
    {
      const saved = await req.vault.read(req.host);
      if (userId && saved.username && valueOf(await call(userId, FILL_FIELD_FUNCTION, [saved.username])) === true) fields.push('username');
      if (saved.password && valueOf(await call(pwId, FILL_FIELD_FUNCTION, [saved.password, true])) === true) fields.push('password');
    }
    if (!fields.includes('password')) throw new BrowserActionError('eval-error', 'the page did not take the saved password');
    const submitted = req.submit === true && valueOf(await call(pwId, SUBMIT_FORM_FUNCTION)) === true;
    return { fields, submitted };
  } catch (error) {
    if (error instanceof BrowserActionError) throw error;
    throw new BrowserActionError('refused', 'Secret fill unavailable. Hand the tab to the person.');
  } finally {
    endSecret?.();
    for (const objectId of objects) void cdp('Runtime.releaseObject', { objectId }).catch(() => undefined);
  }
}
