import { pageWaitPolicy, pageWaitRequest, pausePageWait, interruptiblePageRead, type PageWaitOptions } from './browser-page-wait.js';
import { creditPrice } from './browser-credit-price.js';
// DESKTOP-BROWSER-AGENT-TOOLS — what an agent can do to the in-app browser page, as CDP calls over Electron's in-process
// `webContents.debugger` (no remote-debugging port, no Playwright). Pure over an injected `cdp(method, params)` so the
// rules (password fields refused, evaluate side-effect free, selector waits bounded) are tested without Electron.
// DESKTOP-BROWSER-ELEMENT-PICK — the picked element's description (selector · outerHTML snippet · box) is built here too.
// Shared by the desktop browser (apps/desktop) and the companion hub (src/browser-companion) — lives under src/ so the
// published package carries it (ELANOUS-BROWSER-EXT-COMPANION packaging P0 · 0.4.5).

import { NOTICE_CONTAINER, noticeButtonPriority } from './browser-notices.js';
import { browserApprovalWords } from './browser-approval-words.js';
import interactionPolicy from '../../graphs/policies/browser-page-interaction.yaml';
import { createHash } from 'node:crypto';
import { linesPart, PART_LINE } from './page-part.js';
import { beginBrowserReferences, dropBrowserReferences, backendForReference, browserSnapshotText, rememberBrowserSnapshot, rememberBrowserPicture, pictureStamp, backendForPosition, prepareBrowserTarget, referenceCdp, FIND_BROWSER_TARGET, REFERENCE_SELECTOR } from './browser-references.js';
import { estimateTokens } from '../tokens.js';
import { pinBrowserClick, type BrowserPendingClick } from './browser-pending-click.js';
import { formAnnotation } from './browser-form.js';
import { permitsNavigation, handoffRequired, linkToAnotherSite } from './page-trust.js';
import { CLICK_KIND_EXPRESSION, decideReversibility, type ClickKind } from '../harness/browser-act-reversibility.js';
import type { CursorPreview, CursorStatus, CursorTarget } from './browser-agent-cursor.js';
import { pickDesignLines, type PickSource, type PickStyles } from './browser-element-pick.js';

export { backAction, forwardAction, reloadAction, agentTabs, refuseUnlessAgentTab } from './browser-agent-nav.js';
export { uploadAction } from './browser-upload.js';

export type Cdp = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;

export { BrowserActionError } from './browser-action-error.js';
import { BrowserActionError } from './browser-action-error.js';
import { FORM_CHOICE, FORM_LINK, PAGE_CHOICE } from './browser-form-choice.js';
import { SECRET_FIELD } from './browser-secret-fields.js';
import { OWN_AGREEMENT } from './browser-sign-up-page.js';
import { formFields, readBack, setWholeValue, takesWholeValue } from './browser-field-readback.js';

/** Nobody answered the question in time. Nothing is allowed, as after a no, but nobody is said to have refused. */
export const noAnswer = (question: string): BrowserActionError =>
  new BrowserActionError('consent-timeout', `nobody answered in time: ${question}. Nothing was allowed; hand the tab to the person (desktop_browser_handoff)`);
export const isNoAnswer = (err: unknown): boolean => err instanceof BrowserActionError && err.code === 'consent-timeout';

export interface ActionLimits {
  actionTimeoutMs: number;
  snapshotMaxLines: number;
  snapshotLineChars: number;
  evaluateMaxChars: number;
}

const POLL_MS = 100; // not-policy: re-check tick inside a selector wait; how long to wait is the policy (actionTimeoutMs from the YAML)

function requireSelector(selector: unknown): string {
  if (typeof selector !== 'string' || selector.trim() === '') throw new BrowserActionError('bad-request', 'selector must be a non-empty CSS selector');
  return selector;
}

async function evaluateValue(cdp: Cdp, expression: string): Promise<unknown> {
  const res = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  const exception = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
  if (exception) throw new BrowserActionError('eval-error', exception.exception?.description ?? exception.text ?? 'page script failed');
  return (res.result as { value?: unknown } | undefined)?.value;
}

interface TargetActions {
  actionTimeoutMs: number;
  preview?: CursorPreview;
  recordCursor?: (cursor: CursorStatus) => void;
  confirm?: (action: 'click' | 'type', selector: string, target: CursorTarget) => Record<string, unknown>;
  /** Installed by the app, never read from tool arguments. */
  confirmPinned?: (action: 'click' | 'type', selector: string, target: CursorTarget, pending: BrowserPendingClick) => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** The person said yes to choosing on this site in this job (kept by the app). */
  choicesAllowed?: () => boolean;
  approvalLocale?: string;
  creditPressWords?: readonly string[];
  /** App-owned isolated world: page scripts and model evaluate cannot replace the pinned references. */
  confirmationCdp?: Cdp;
  beforeInput?: () => void;
  /** Recheck external safety state after selector waits and before input dispatch. */
  beforeDispatch?: () => Promise<void>;
  /** Before a card or notice dismissal, and again before approval input: keeps page/payment guards on this path. */
  beforeConfirm?: (press?: { labels: readonly string[]; action: string }) => Promise<void>;
}

const findTarget = FIND_BROWSER_TARGET;

async function previewTarget(limits: TargetActions, action: 'click' | 'type' | 'scroll', at: CursorTarget, paused: boolean): Promise<{ cursorPoint?: { x: number; y: number }; cursor?: CursorStatus }> {
  if (!limits.preview) return {};
  let cursor: CursorStatus;
  try {
    // false = the agent tab is not on screen (hidden pane · the person's tab in front): nobody could see a preview,
    // so the receipt carries no cursor field — neither shown nor failed.
    if (!await limits.preview(action, at, paused)) return {};
    cursor = 'cursor_shown';
  } catch {
    cursor = 'cursor_failed';
  }
  limits.recordCursor?.(cursor);
  return { cursor, ...(cursor === 'cursor_shown' ? { cursorPoint: { x: at.x, y: at.y } } : {}) };
}

/** Wait (bounded) for `selector`, scroll it into view, and return its viewport center + facts. */
async function locate(
  cdp: Cdp,
  selector: string,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
  scroll = true,
  /** mark: remember this element under `key` · check: report whether the element is still the one remembered (and forget it). */
  identity?: { mark?: string; check?: string },
  beforeEvaluate?: () => void,
): Promise<CursorTarget & { type: string; editable: boolean; kind?: ClickKind; page?: string; href?: string; download?: boolean; vw?: number; vh?: number; same?: boolean; groupText?: string; leavesPage?: boolean; noticeDismiss?: boolean; choice?: boolean; pageChoice?: boolean; secret?: boolean; ownAgreement?: boolean; blockedFrame?: boolean; press?: { labels: string[]; action: string } }> {
  const expression = `(() => {
    const selector = ${JSON.stringify(selector)};
    const el = (${findTarget})(selector);
    if (!el) return null;
    if (['IFRAME', 'FRAME'].includes(el.tagName)) {
      try {
        const child = el.contentDocument;
        if (!child || !(child.location.origin === location.origin || (child.location.href === 'about:blank' && child.defaultView.top.location.origin === location.origin))) return { blockedFrame: true };
      } catch { return { blockedFrame: true }; }
    }
    if (${scroll}) el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    const mark = ${JSON.stringify(identity?.mark ?? null)};
    const check = ${JSON.stringify(identity?.check ?? null)};
    if (mark) Object.defineProperty(window, mark, { value: new WeakRef(el), configurable: true });
    let same;
    if (check) { same = window[check]?.deref?.() === el; delete window[check]; }
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    let x = r.left + r.width / 2;
    let y = r.top + r.height / 2;
    for (let view = el.ownerDocument.defaultView; view !== window;) {
      const frame = view.frameElement;
      const box = frame.getBoundingClientRect();
      x += box.left + frame.clientLeft;
      y += box.top + frame.clientTop;
      view = frame.ownerDocument.defaultView;
    }
    const element = el;
    const kind = (${FORM_LINK})(el) ? 'navigation' : ${CLICK_KIND_EXPRESSION};
    const notice = (${NOTICE_CONTAINER})(el);
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const words = ${JSON.stringify(interactionPolicy)};
    const inputType = (el.getAttribute('type') || '').toLowerCase();
    const buttonLike = (tag === 'button' || el.getAttribute('role') === 'button' || (tag === 'input' && el.type === 'button')) && inputType !== 'password';
    const buttonLabels = buttonLike ? [el.getAttribute('aria-label'), el.innerText, el.textContent, el.value, el.getAttribute('title')].map(normalize).filter(Boolean) : [];
    const form = el.form || el.closest('form');
    const filled = owner => {
      if (!owner) return false;
      const Form = owner.ownerDocument.defaultView.HTMLFormElement;
      const controls = Object.getOwnPropertyDescriptor(Form.prototype, 'elements').get.call(owner);
      return Array.from(controls).some(control => !['button', 'submit', 'reset'].includes(control.type) && (['checkbox', 'radio'].includes(control.type) ? control.checked : !!control.value))
        || Array.from(owner.querySelectorAll('[contenteditable]')).some(control => control.isContentEditable && !!control.textContent.trim());
    };
    const noticeDismiss = !!notice
      && buttonLike && !el.disabled && el.getAttribute('aria-disabled') !== 'true' && buttonLabels.length > 0
      && buttonLabels.every(label => words.dismiss_labels.includes(label) && !words.never_dismiss_labels.some(word => label.includes(word)))
      && !el.closest('a[href]') && !el.hasAttribute('formaction') && (!form || (el.type === 'button' && !filled(form)))
      && !Array.from(notice.querySelectorAll('form')).some(filled);

    const choice = (${FORM_CHOICE})(el);
    const pageChoice = (${PAGE_CHOICE})(el);
    const secret = (${SECRET_FIELD})(el);
    const ownAgreement = (${OWN_AGREEMENT})(el);
    const label = (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText || (tag === 'a' || tag === 'button' ? el.textContent : '') || el.getAttribute('title') || el.getAttribute('placeholder') || ${selector === REFERENCE_SELECTOR ? "''" : 'selector'}).replace(/\\s+/g, ' ').trim();
    const link = el.closest('a[href],area[href]');
    // Native getter: a control named "action" shadows form.action and would never compare equal.
    const Form = el.ownerDocument.defaultView.HTMLFormElement;
    const formAction = (form) => form instanceof Form ? Object.getOwnPropertyDescriptor(Form.prototype, 'action').get.call(form) : undefined;
    const href = link?.href ?? (el.hasAttribute('formaction') && el.form ? el.formAction : formAction(el.form));
    const groupText = (el.closest('[role=group],fieldset') || el.parentElement)?.innerText || '';
    const press = buttonLike || (tag === 'input' && ['submit', 'image', 'reset'].includes(inputType)) ? { labels: [el.innerText, el.textContent, el.getAttribute('aria-label'), el.value, el.getAttribute('alt')].filter(Boolean).map(String), action: el.getAttribute('formaction') || el.form?.getAttribute('action') || '' } : undefined;
    const leavesPage = !!link?.href && /^https?:/.test(link.href) && link.href.split('#')[0] !== location.href.split('#')[0];
    return { groupText, leavesPage, href, download: link?.hasAttribute('download'), x, y, w: r.width, h: r.height, label, kind, noticeDismiss, choice, pageChoice, secret, ownAgreement, press, page: location.href, vw: innerWidth, vh: innerHeight, same,
      type: (el.getAttribute('type') || '').toLowerCase(),
      editable: tag === 'input' || tag === 'textarea' || el.isContentEditable };
  })()`;
  const started = now();
  for (;;) {
    let found: (Awaited<ReturnType<typeof locate>> & { w: number; h: number }) | null;
    try {
      beforeEvaluate?.();
      found = (await evaluateValue(cdp, expression)) as typeof found;
    } catch (err) {
      if (err instanceof BrowserActionError && err.code === 'eval-error') throw new BrowserActionError('bad-request', `invalid selector ${selector}: ${err.message}`);
      throw err;
    }
    if (found?.blockedFrame) throw new BrowserActionError('refused', 'Foreign frames are for the person. Hand the tab to the person.');
    if (found && found.w > 0 && found.h > 0) return found;
    if (now() - started >= timeoutMs) {
      throw new BrowserActionError('not-found', found ? `element ${selector} is not visible` : `no element matches ${selector}`);
    }
    await sleep(POLL_MS);
  }
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** After the preview dwell: the target must still be the one the person was shown, or the action is refused. */
async function assertSameTarget(
  cdp: Cdp,
  selector: string,
  at: Awaited<ReturnType<typeof locate>> & { mark?: string },
  verb: 'clicking' | 'typing',
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<void> {
  const current = await locate(cdp, selector, 0, sleep, now, false, at.mark ? { check: at.mark } : undefined).catch(() => undefined);
  // Same element (not merely a look-alike re-rendered in its place), same page, same place.
  if (!current || (at.mark && current.same !== true) || current.href !== at.href || current.download !== at.download || current.page !== at.page || current.kind !== at.kind || current.noticeDismiss !== at.noticeDismiss || current.choice !== at.choice || current.pageChoice !== at.pageChoice || current.label !== at.label || current.type !== at.type || current.editable !== at.editable || current.x !== at.x || current.y !== at.y) {
    throw new BrowserActionError('refused', `The target changed before ${verb}. Take a new snapshot.`);
  }
}

/** A one-off key the located element is remembered under until the post-preview check. */
const targetMark = () => `__elanousTarget_${Math.random().toString(36).slice(2)}`;

/** Keep an off-screen target's preview on the visible edge, pointing the way the page is about to move. */
const EDGE_MARGIN_PX = 12;
function onScreen(at: Awaited<ReturnType<typeof locate>>): CursorTarget {
  const clamp = (v: number, max?: number) => (typeof max === 'number' && max > 2 * EDGE_MARGIN_PX ? Math.min(Math.max(v, EDGE_MARGIN_PX), max - EDGE_MARGIN_PX) : v);
  return { x: clamp(at.x, at.vw), y: clamp(at.y, at.vh), ...(at.label ? { label: at.label } : {}) };
}

async function dispatchBrowserClick(cdp: Cdp, point: { x: number; y: number }): Promise<void> {
  const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
}

export async function clickAction(
  cdp: Cdp,
  args: { selector?: unknown; ref?: unknown; position?: unknown },
  limits: TargetActions,
  sleep = realSleep,
  now = Date.now,
): Promise<{ clicked?: string; x?: number; y?: number; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus; confirmation?: Record<string, unknown> }> {
  const originalCdp = cdp;
  const prepared = await prepareBrowserTarget(cdp, args, true);
  cdp = prepared.cdp;
  const selector = prepared.selector;
  const mark = limits.preview ? targetMark() : undefined;
  const at = { ...(await locate(cdp, selector, limits.actionTimeoutMs, sleep, now, !prepared.point, mark ? { mark } : undefined)), mark };
  if (at.download || (at.href !== undefined && !permitsNavigation(at.page ?? '', at.href))) {
    throw new BrowserActionError('refused', at.leavesPage && !at.download && at.href ? linkToAnotherSite(at.href) : handoffRequired);
  }
  if (at.ownAgreement) throw new BrowserActionError('refused', 'On a sign-up page this box is not pressed one by one. Call desktop_browser_fill_form: when the person chose it in the settings, it ticks the required terms and says so. If it says nothing about terms, they are the person\'s: fill the other fields, then hand the tab over (desktop_browser_handoff).');
  // A link to another page spends nothing by itself, whatever amounts are written around it.
  const creditWords = at.leavesPage ? [] : limits.creditPressWords ?? [];
  const allowedChoice = at.pageChoice === true && limits.choicesAllowed?.() === true;
  const paused = !!creditPrice(at.label ?? '', at.groupText ?? '', creditWords) || (!at.noticeDismiss && !at.choice && !allowedChoice && !decideReversibility({ kind: at.kind, policy: 'navigation-only' }).allowed);
  if (paused && !limits.confirm && !limits.confirmPinned) {
    throw new BrowserActionError('refused', 'This action requires a decision card. Hand the tab to the person to complete it.');
  }
  const cursor = await previewTarget(limits, 'click', prepared.point ? { ...at, ...prepared.point } : at, paused);
  if (limits.preview) await assertSameTarget(cdp, selector, at, 'clicking', sleep, now);
  await limits.beforeDispatch?.();
  if (paused || at.noticeDismiss || at.choice || allowedChoice) await limits.beforeConfirm?.(at.press);
  limits.beforeInput?.();
  if (paused) return { ...cursor, confirmation: limits.confirmPinned
    ? await limits.confirmPinned('click', selector, at, await pinBrowserClick(prepared.backendNodeId && limits.confirmationCdp ? referenceCdp(limits.confirmationCdp, prepared.backendNodeId) : limits.confirmationCdp ?? cdp, selector, false, async () => { await limits.beforeDispatch?.(); await limits.beforeConfirm?.(); limits.beforeInput?.(); }, limits.approvalLocale, creditWords, prepared.point ? async (signal, press) => {
      signal?.throwIfAborted();
      const current = await backendForPosition(originalCdp, args.position);
      if (current.backendNodeId !== prepared.backendNodeId) return { ok: false, code: 'confirmation-changed' };
      return press(current.point);
    } : undefined))
    : limits.confirm?.('click', selector, at) };
  if (prepared.point) { await backendForPosition(originalCdp, args.position); at.x = prepared.point.x; at.y = prepared.point.y; }
  await dispatchBrowserClick(cdp, at);
  return { clicked: selector, x: Math.round(at.x), y: Math.round(at.y), ...cursor };
}

export async function typeAction(
  cdp: Cdp,
  args: { selector?: unknown; ref?: unknown; text?: unknown; clear?: unknown; submit?: unknown },
  limits: TargetActions,
  sleep = realSleep,
  now = Date.now,
): Promise<{ typed: number; into: string; submitted: boolean; note?: string; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus; confirmation?: Record<string, unknown> }> {
  const prepared = await prepareBrowserTarget(cdp, args);
  cdp = prepared.cdp;
  const selector = prepared.selector;
  if (typeof args.text !== 'string') throw new BrowserActionError('bad-request', 'text must be a string');
  const mark = limits.preview ? targetMark() : undefined;
  const at = { ...(await locate(cdp, selector, limits.actionTimeoutMs, sleep, now, !prepared.point, mark ? { mark } : undefined)), mark };
  // Credentials never pass through an agent: a password field is for the person (or, later, the vault fill).
  if (at.type === 'password' || at.secret) throw new BrowserActionError('refused', 'typing into a password field is not allowed; the person types it. On a sign-up page fill the other fields first, then hand the tab over (desktop_browser_handoff)');
  if (!at.editable) throw new BrowserActionError('bad-request', `${selector} is not a text field`);
  const submit = args.submit === true;
  if (submit && at.href !== undefined && !permitsNavigation(at.page ?? '', at.href)) {
    throw new BrowserActionError('refused', handoffRequired);
  }
  const paused = submit;
  if (paused && !limits.confirm && !limits.confirmPinned) {
    throw new BrowserActionError('refused', 'Submitting requires a decision card. Hand the tab to the person to complete it.');
  }
  const cursor = await previewTarget(limits, 'type', at, paused);
  if (limits.preview) await assertSameTarget(cdp, selector, at, 'typing', sleep, now);
  await limits.beforeDispatch?.();
  if (paused) await limits.beforeConfirm?.();
  limits.beforeInput?.();
  const clear = args.clear === true;
  const focused = await evaluateValue(cdp, `(() => {
    const el = (${findTarget})(${JSON.stringify(selector)});
    if (!el || (${SECRET_FIELD})(el) || (!el.matches('input, textarea') && !el.isContentEditable)) return false;
    el.focus();
    if (${clear}) {
      if ('select' in el && typeof el.select === 'function') el.select();
      else el.ownerDocument.execCommand('selectAll');
    } else if ('value' in el && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(el.value.length, el.value.length); } catch {}
    }
    return true;
  })()`);
  if (focused !== true) throw new BrowserActionError('refused', 'The text field changed before typing. Take a new snapshot.');
  limits.beforeInput?.();
  const inPage = (expression: string) => evaluateValue(cdp, expression);
  if (takesWholeValue(at.type)) await setWholeValue(inPage, findTarget, selector, at.type, args.text);
  else if (args.text.length > 0) await cdp('Input.insertText', { text: args.text });
  // Read the field, do not trust the key strokes. Before a submit: an unfilled field is never sent.
  const kept = await readBack(inPage, findTarget, selector, args.text);
  if (paused) return { ...cursor, ...kept, typed: args.text.length, into: selector, submitted: false, confirmation: limits.confirmPinned
    ? await limits.confirmPinned('type', selector, at, await pinBrowserClick(prepared.backendNodeId && limits.confirmationCdp ? referenceCdp(limits.confirmationCdp, prepared.backendNodeId) : limits.confirmationCdp ?? cdp, selector, true, async () => { await limits.beforeDispatch?.(); await limits.beforeConfirm?.(); limits.beforeInput?.(); }, limits.approvalLocale, limits.creditPressWords))
    : limits.confirm?.('type', selector, at) };
  if (submit) {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  return { typed: args.text.length, into: selector, submitted: submit, ...kept, ...cursor };
}

/** Additional input primitives. These are shared building blocks; callers must enforce their own
 * page ownership, confirmation and receipt boundaries before exposing them as browser tools. */
export async function hoverAction(cdp: Cdp, args: Record<string, unknown>, limits: ActionLimits & { beforeInput?: () => void }): Promise<{ hovered: string }> {
  const prepared = await prepareBrowserTarget(cdp, args);
  cdp = prepared.cdp;
  const selector = prepared.selector;
  const at = await locate(cdp, selector, limits.actionTimeoutMs, realSleep, Date.now, true, undefined, limits.beforeInput);
  limits.beforeInput?.();
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  return { hovered: selector };
}

/** Deliberately allow only non-text navigation keys; character input belongs to typeAction. */
export async function pressKeyAction(cdp: Cdp, args: Record<string, unknown>): Promise<{ key: string }> {
  const keys: Record<string, number> = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
  const key = args.key;
  if (typeof key !== 'string' || !Object.hasOwn(keys, key)) throw new BrowserActionError('bad-request', 'key must be a supported navigation key');
  if (key === 'Enter') throw new BrowserActionError('refused', 'Enter may submit or activate a control; use click or type with submit so confirmation can be requested');
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: keys[key] });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: keys[key] });
  return { key };
}

export async function selectOptionAction(cdp: Cdp, args: Record<string, unknown>): Promise<{ selected: string }> {
  const prepared = await prepareBrowserTarget(cdp, args);
  cdp = prepared.cdp;
  const selector = prepared.selector;
  if (typeof args.value !== 'string') throw new BrowserActionError('bad-request', 'value must be a string');
  const result = await evaluateValue(cdp, `(() => {
    const el = (${findTarget})(${JSON.stringify(selector)});
    if (!el) return 'not-found';
    if (el.tagName !== 'SELECT' || el.disabled) return 'refused';
    const option = Array.from(el.options).find(o => o.value === ${JSON.stringify(args.value)} && !o.disabled && !o.parentElement?.disabled);
    if (!option) return 'not-found';
    el.value = option.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'ok';
  })()`);
  if (result !== 'ok') throw new BrowserActionError(result === 'refused' ? 'refused' : 'not-found', 'select or enabled option not found');
  return { selected: args.value };
}

export async function waitForPageAction(cdp: Cdp, args: Record<string, unknown>, limits: ActionLimits, options: PageWaitOptions = {}): Promise<{ matched: 'selector' | 'text' | 'stable' }> {
  const policy = options.policy ?? pageWaitPolicy();
  if (args.ref !== undefined) { const prepared = await prepareBrowserTarget(cdp, { ref: args.ref, selector: args.selector }); cdp = prepared.cdp; args = { ...args, ref: undefined, selector: prepared.selector }; }
  const request = pageWaitRequest(args, policy);
  const now = options.now ?? Date.now;
  const pause = options.pause ?? pausePageWait;
  const startedAt = now();
  const deadline = startedAt + request.timeout;
  const controller = new AbortController();
  const deadlineError = () => new BrowserActionError('timeout', 'The wait ended at its deadline. Take a new snapshot; do not repeat a previous press.');
  const timer = setTimeout(() => controller.abort(deadlineError()), request.timeout || limits.actionTimeoutMs); // The wait ends even when a renderer read stalls; 0 is one look.
  options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal };
  // Count completed sampling intervals too: injected or adjusted clocks cannot keep this loop alive forever.
  let sampledMs = 0;
  const observedTime = () => Math.max(now(), startedAt + sampledMs);
  try {
    let previous: string | undefined;
    let unchangedAt = startedAt;
    const expression = `(() => {
      const el = ${args.selector === undefined ? 'document.body' : `(${findTarget})(${JSON.stringify(args.selector)})`};
      const text = document.body?.innerText || '';
      const present = !!el && ${args.text === undefined ? 'true' : `(el.innerText || '').includes(${JSON.stringify(args.text)})`};
      const progress = document.querySelector('[role=progressbar],progress');
      const ariaValue = progress?.getAttribute?.('aria-valuenow');
      const ariaMin = Number(progress?.getAttribute?.('aria-valuemin') ?? 0);
      const ariaMax = Number(progress?.getAttribute?.('aria-valuemax') ?? 100);
      const percent = ariaValue != null ? 100 * (Number(ariaValue) - ariaMin) / (ariaMax - ariaMin)
        : progress?.max ? 100 * progress.value / progress.max : undefined;
      const written = text.match(/(?:^|[^0-9])([0-9]{1,3}(?:\\.[0-9]+)?)\\s*%/);
      return { present, signature: document.body?.innerHTML ?? text, percent: Number.isFinite(percent) ? percent : (written ? Number(written[1]) : undefined) };
    })()`;
    for (;;) {
      options.signal?.throwIfAborted();
      if (options.check) await interruptiblePageRead(options.check(), options.signal);
      options.signal?.throwIfAborted();
      const value = await interruptiblePageRead(evaluateValue(cdp, expression), options.signal) as { present?: boolean; signature?: string; percent?: number } | boolean;
      options.signal?.throwIfAborted();
      const read: { present?: boolean; signature?: string; percent?: number } = typeof value === 'boolean' ? { present: value } : value;
      if (!read || typeof read.present !== 'boolean') throw new BrowserActionError('eval-error', 'Could not inspect the wait condition. Take a new snapshot.');
      const time = observedTime();
      if (read.signature !== previous) { previous = read.signature; unchangedAt = time; }
      options.progress?.({ reason: request.reason, reasonTemplate: request.reasonTemplate, reasonTarget: request.reasonTarget, startedAt, deadline, elapsedMs: time - startedAt,
        ...(typeof read.percent === 'number' && Number.isFinite(read.percent) && read.percent >= 0 && read.percent <= 100 ? { percent: read.percent } : {}) });
      const matched = request.condition === 'stable' ? time - unchangedAt >= policy.stableMs
        : request.condition === 'disappears' ? !read.present : read.present;
      if (matched) return { matched: request.condition === 'stable' ? 'stable' : args.text === undefined ? 'selector' : 'text' };
      if (time >= deadline) throw deadlineError();
      // Page work can take minutes: observe at the policy pace without consuming model turns.
      const interval = Math.min(policy.pollMs, deadline - time);
      await interruptiblePageRead(pause(interval, options.signal), options.signal);
      sampledMs = time - startedAt + interval;
    }
  } finally { clearTimeout(timer); }
}

export async function scrollAction(
  cdp: Cdp,
  args: { selector?: unknown; ref?: unknown; position?: unknown },
  limits: TargetActions,
): Promise<{ scrolled: string; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus }> {
  const prepared = await prepareBrowserTarget(cdp, args);
  cdp = prepared.cdp;
  const selector = prepared.selector;
  // Preview first (the target as it is now, held on the visible edge if it is off-screen), then scroll.
  const before = await locate(cdp, selector, limits.actionTimeoutMs, realSleep, Date.now, false);
  const cursor = await previewTarget(limits, 'scroll', onScreen(before), false);
  limits.beforeInput?.();
  await locate(cdp, selector, 0, realSleep, Date.now, true);
  return { scrolled: selector, ...cursor };
}

/** Read-only evaluate: V8 refuses any side effect (throwOnSideEffect), and password values are not readable. */
export async function evaluateAction(
  cdp: Cdp,
  args: { expression?: unknown },
  limits: Pick<ActionLimits, 'actionTimeoutMs' | 'evaluateMaxChars'>,
  /** BROWSER-SECRET-INJECT — run in this execution context (the agent's isolated world, where password values read empty). */
  contextId?: number,
): Promise<{ value: string; truncated: boolean }> {
  if (typeof args.expression !== 'string' || args.expression.trim() === '') throw new BrowserActionError('bad-request', 'expression must be a non-empty string');
  if (/password/i.test(args.expression)) throw new BrowserActionError('refused', 'expressions that touch password fields are not allowed');
  const res = await cdp('Runtime.evaluate', {
    expression: args.expression,
    returnByValue: true,
    throwOnSideEffect: true,
    timeout: limits.actionTimeoutMs,
    ...(contextId !== undefined ? { contextId } : {}),
  });
  const exception = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
  if (exception) {
    const detail = exception.exception?.description ?? exception.text ?? 'evaluation failed';
    const sideEffect = /side.?effect/i.test(detail);
    throw new BrowserActionError(sideEffect ? 'refused' : 'eval-error', sideEffect ? `read-only evaluate refused a possible side effect (${detail}). Read with document.querySelector / querySelectorAll and property reads (textContent, innerText, getAttribute, href).` : detail);
  }
  const value = (res.result as { value?: unknown; type?: string } | undefined);
  const text = value?.type === 'undefined' ? 'undefined' : JSON.stringify(value?.value ?? null) ?? 'undefined';
  const truncated = text.length > limits.evaluateMaxChars;
  return { value: truncated ? text.slice(0, limits.evaluateMaxChars) : text, truncated };
}

interface AxNode {
  backendDOMNodeId?: number;
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  childIds?: string[];
  parentId?: string;
  properties?: Array<{ name: string; value?: { value?: unknown } }>;
}

const SKIP_ROLES = new Set(['none', 'generic', 'InlineTextBox', 'LineBreak', 'presentation']);
/** Editable roles: the node is printed, its subtree (the typed value as text children) is not. */
const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

/** Accessibility snapshot as indented «role "name"» lines (values are never printed — no form contents, no secrets). */
export async function snapshotAction(
  cdp: Cdp,
  limits: Pick<ActionLimits, 'snapshotMaxLines' | 'snapshotLineChars'>,
  args: { selector?: unknown; ref?: unknown; position?: unknown; from?: unknown } = {},
): Promise<{ trust: 'untrusted'; snapshot: string; lines: number; from: number; total: number; truncated: boolean; estimatedTokens: number; namedContentNodes: number }> {
  // The first line wanted, counted from 1: a long page is read on from where the last part ended.
  const from = args.from === undefined ? 1 : args.from;
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 1) throw new BrowserActionError('bad-request', 'from is a line number, 1 or more.');
  let backendNodeId: number | undefined;
  if (args.ref !== undefined) {
    if (args.selector !== undefined) throw new BrowserActionError('bad-request', 'Pass exactly one of ref or selector.');
    backendNodeId = await backendForReference(cdp, args.ref);
  } else if (args.selector !== undefined) {
    const selector = requireSelector(args.selector);
    const doc = await cdp('DOM.getDocument', {});
    let match: Record<string, unknown>;
    try { match = await cdp('DOM.querySelector', { nodeId: (doc.root as { nodeId: number }).nodeId, selector }); }
    catch (error) {
      if (error instanceof BrowserActionError || (error instanceof Error && error.name === 'CompanionError')) throw error;
      throw new BrowserActionError('bad-request', 'Cannot resolve snapshot selector. Take a new snapshot.');
    }
    if (!match.nodeId) throw new BrowserActionError('not-found', 'Snapshot region not found. Take a new snapshot.');
    const described = await cdp('DOM.describeNode', { nodeId: match.nodeId });
    backendNodeId = (described.node as { backendNodeId?: number } | undefined)?.backendNodeId;
    if (!backendNodeId) throw new BrowserActionError('not-found', 'Snapshot region is no longer available. Take a new snapshot.');
  }
  const res = await cdp('Accessibility.getFullAXTree', {});
  const nodes = (res.nodes as AxNode[] | undefined) ?? [];
  const foreignFrames: string[] = [];
  {
    interface FrameTree { frame: { id: string; url?: string }; childFrames?: FrameTree[] }
    const tree = (await cdp('Page.getFrameTree')).frameTree as FrameTree | undefined;
    const origin = (url: string) => { try { return new URL(url).origin; } catch { return ''; } };
    const topOrigin = origin(tree?.frame.url ?? '');
    const visitFrame = async (frame: FrameTree) => {
      const frameOrigin = origin(frame.frame.url ?? '');
      if (frameOrigin && frameOrigin !== 'null' && frameOrigin !== topOrigin) {
        foreignFrames.push(`frame "${frameOrigin}" [cross-site; person only]`); return;
      }
      const child = await cdp('Accessibility.getFullAXTree', { frameId: frame.frame.id });
      const prefix = `${frame.frame.id}:`;
      for (const node of (child.nodes as AxNode[] | undefined) ?? []) nodes.push({ ...node, nodeId: prefix + node.nodeId, parentId: node.parentId ? prefix + node.parentId : undefined, childIds: node.childIds?.map(id => prefix + id) });
      for (const nested of frame.childFrames ?? []) await visitFrame(nested);
    };
    for (const child of tree?.childFrames ?? []) await visitFrame(child);
  }
  const references = nodes.some(n => n.backendDOMNodeId) ? await beginBrowserReferences(cdp) : undefined;
  if (!references) dropBrowserReferences(cdp);
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  let roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
  if (backendNodeId !== undefined) {
    const region = nodes.find((n) => n.backendDOMNodeId === backendNodeId);
    if (!region) throw new BrowserActionError('not-found', 'Region has no accessibility node. Omit selector or request a screenshot if visual context is needed.');
    // Starting inside an editable subtree must not bypass field-value suppression.
    const seen = new Set<string>();
    for (let parent = region.parentId && byId.get(region.parentId); parent; parent = parent.parentId && byId.get(parent.parentId)) {
      if (seen.has(parent.nodeId) || FIELD_ROLES.has(String(parent.role?.value))) {
        throw new BrowserActionError('refused', 'Select the field itself or a containing region.');
      }
      seen.add(parent.nodeId);
    }
    roots = [region];
  }
  const noticeButtons = backendNodeId === undefined ? await noticeButtonPriority(cdp, nodes, limits.snapshotMaxLines) : new Set<string>();
  // Every line of the page; only the ones asked for are written out.
  const out: Array<() => string | Promise<string>> = [];
  let namedContentNodes = 0;
  const visited = new Set<string>();
  const visit = (node: AxNode, depth: number): void => {
    if (visited.has(node.nodeId)) return;
    visited.add(node.nodeId);
    const role = typeof node.role?.value === 'string' ? node.role.value : '';
    const name = typeof node.name?.value === 'string' ? node.name.value.replace(/\s+/g, ' ').trim() : '';
    const keep = !node.ignored && role !== '' && !SKIP_ROLES.has(role) && !(role === 'StaticText' && name === '');
    let nextDepth = depth;
    if (keep) {
      if (name && !['RootWebArea', 'WebArea', 'document'].includes(role)) namedContentNodes++;
      const flags = (node.properties ?? [])
        .filter((p) => ['focused', 'checked', 'disabled', 'expanded', 'selected'].includes(p.name) && p.value?.value === true)
        .map((p) => p.name);
      out.push(() => {
        const ref = node.backendDOMNodeId && references && !['StaticText', 'InlineTextBox'].includes(role) ? references.add(node.backendDOMNodeId) : undefined;
        const row = role === 'row' ? (node.childIds ?? []).map(id => byId.get(id)).filter(Boolean).map(cell => {
          const text = (n: AxNode): string => {
            if (FIELD_ROLES.has(String(n.role?.value))) return String(n.name?.value ?? '');
            const children = (n.childIds ?? []).map(id => byId.get(id)).filter(Boolean);
            return children.length ? children.map(child => text(child!)).join(' ') : String(n.name?.value ?? '');
          };
          return text(cell!);
        }).join(' | ') : '';
        const format = (prefix = '') => {
          const line = `${'  '.repeat(depth)}${ref ? '[' + ref + '] ' : ''}${prefix}${role === 'StaticText' ? 'text' : role}${name ? ` "${name}"` : ''}${row ? ` "${row.replace(/\s+/g, ' ')}"` : ''}${flags.length ? ` [${flags.join(',')}]` : ''}`;
          return line.length > limits.snapshotLineChars ? `${line.slice(0, limits.snapshotLineChars - 1)}…` : line;
        };
        return FIELD_ROLES.has(role) && node.backendDOMNodeId
          ? formAnnotation(cdp, node.backendDOMNodeId, ref ?? node.nodeId, name).then(format)
          : format();
      });
      nextDepth = depth + 1;
    }
    if (role === 'row') {
      const visitControls = (candidate: AxNode): void => {
        const childRole = String(candidate.role?.value);
        if (FIELD_ROLES.has(childRole) || ['button', 'link', 'checkbox', 'radio', 'switch', 'slider', 'tab', 'menuitem'].includes(childRole)) { visit(candidate, nextDepth); return; }
        for (const id of candidate.childIds ?? []) { const child = byId.get(id); if (child) visitControls(child); }
      };
      for (const id of node.childIds ?? []) { const child = byId.get(id); if (child) visitControls(child); }
      return;
    }
    if (FIELD_ROLES.has(role) || ['iframe', 'frame'].includes(role.toLowerCase())) return;
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, nextDepth);
    }
  };
  if (backendNodeId === undefined) {
    for (const node of nodes) if (['dialog', 'alertdialog'].includes(String(node.role?.value)) || (String(node.role?.value) === 'region' && interactionPolicy.notice_labels.some((word: string) => String(node.name?.value).toLowerCase().includes(word)))) visit(node, 0);
  }
  if (backendNodeId === undefined && noticeButtons.size) {
    if (!nodes.some(node => ['dialog', 'alertdialog'].includes(String(node.role?.value)))) out.unshift(() => 'Notice on the page; its buttons come first.');
    for (const node of nodes) if (noticeButtons.has(node.nodeId)) visit(node, 0);
  }
  for (const root of roots) visit(root, 0);
  if (backendNodeId === undefined) for (const frame of foreignFrames) out.push(() => frame);
  const total = out.length;
  if (from > Math.max(1, total)) throw new BrowserActionError('bad-request', `The page has ${total} lines.`);
  const lines = await Promise.all(out.slice(from - 1, from - 1 + limits.snapshotMaxLines).map(line => line()));
  const count = lines.length;
  const truncated = from - 1 + count < total;
  if (truncated || from > 1) lines.push(linesPart(from, count, total));
  references?.commit();
  const snapshot = lines.join('\n');
  if (from === 1) rememberBrowserSnapshot(cdp, snapshot); // changes are told against the top of the page
  return { trust: 'untrusted', snapshot, lines: count, from, total, truncated, estimatedTokens: estimateTokens(snapshot), namedContentNodes };
}

export async function screenshotAction(cdp: Cdp): Promise<{ mediaType: 'image/png'; dataB64: string }> {
  let before: Awaited<ReturnType<typeof pictureStamp>> | undefined;
  try { before = await pictureStamp(cdp); } catch (error) {
    if (!(error instanceof BrowserActionError) || error.code !== 'refused' || !/screenshot expired/.test(error.message)) throw error;
  }
  const res = await cdp('Page.captureScreenshot', { format: 'png' });
  if (typeof res.data !== 'string' || res.data === '') throw new BrowserActionError('eval-error', 'the page returned no screenshot');
  await rememberBrowserPicture(cdp, res.data, before);
  return { mediaType: 'image/png', dataB64: res.data };
}

/** Print the current page without opening the native print dialog. */
export async function printPdfAction(cdp: Cdp, args: Record<string, unknown>): Promise<{ dataB64: string }> {
  const range = args.pageRanges;
  if (range !== undefined && (typeof range !== 'string' || !/^(?:[1-9]\d*(?:-[1-9]\d*)?)(?:\s*,\s*[1-9]\d*(?:-[1-9]\d*)?)*$/.test(range))) {
    throw new BrowserActionError('bad-request', 'pageRanges must be a comma-separated list of page numbers or ranges, e.g. 1-3,5');
  }
  const result = await cdp('Page.printToPDF', { printBackground: true, ...(range ? { pageRanges: range } : {}) });
  if (typeof result.data !== 'string' || !result.data.startsWith('JVBERi0')) throw new BrowserActionError('eval-error', 'the page returned no valid PDF');
  return { dataB64: result.data };
}

/** Function run on the picked node (Runtime.callFunctionOn): a stable-enough CSS selector, an outerHTML snippet, the box. */
export const PICK_DESCRIBE_FUNCTION = `function (maxHtml) {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return null;
  const esc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\\\$&');
  const unique = (sel) => { try { return document.querySelectorAll(sel).length === 1; } catch { return false; } };
  const part = (node) => {
    if (node.id) return '#' + esc(node.id);
    let s = node.tagName.toLowerCase();
    const testId = node.getAttribute('data-testid');
    if (testId) return s + '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
    const classes = Array.from(node.classList).filter((c) => !/[:\\[\\]\\/]/.test(c)).slice(0, 2);
    if (classes.length) s += '.' + classes.map(esc).join('.');
    const parent = node.parentElement;
    if (parent) {
      const same = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
      if (same.length > 1) s += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
    }
    return s;
  };
  let selector = part(el);
  let node = el;
  while (!unique(selector) && node.parentElement && node.parentElement !== document.documentElement) {
    node = node.parentElement;
    selector = part(node) + ' > ' + selector;
  }
  const r = el.getBoundingClientRect();
  // The markup goes to the chat: what a password field holds is not in it.
  const inputs = node => [node, ...node.querySelectorAll('*')].filter(part => part.tagName === 'INPUT');
  const secret = inputs(el).map(field => (${SECRET_FIELD})(field) && field.hasAttribute('value'));
  const copy = secret.includes(true) ? el.cloneNode(true) : el;
  if (copy !== el) inputs(copy).forEach((field, at) => { if (secret[at]) field.removeAttribute('value'); });
  const html = copy.outerHTML;
  return {
    selector,
    outerHTML: html.length > maxHtml ? html.slice(0, maxHtml) + '…' : html,
    rect: { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height },
    text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200),
  };
}`;

export interface PickedElement {
  selector: string;
  outerHTML: string;
  rect: { x: number; y: number; width: number; height: number };
  text: string;
  url: string;
  title: string;
  screenshotPath?: string;
  /** DESKTOP-BROWSER-ELEMENT-PICK v1 — computed styles (policy list) and, on a local dev server, the source location. */
  styles?: PickStyles;
  source?: PickSource | null;
}

/** The text that goes into the chat input for a picked element. */
export function pickAttachmentText(pick: PickedElement): string {
  const lines = [
    `[Picked element] ${pick.url}`,
    `selector: ${pick.selector}`,
    `box: ${Math.round(pick.rect.x)},${Math.round(pick.rect.y)} ${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)}`,
  ];
  if (pick.text) lines.push(`text: ${pick.text}`);
  lines.push(...pickDesignLines(pick.styles, pick.source));
  if (pick.screenshotPath) lines.push(`screenshot: ${pick.screenshotPath}`);
  lines.push('```html', pick.outerHTML, '```', '');
  return lines.join('\n');
}

/** Script run in the app page (PWA): hand a browser selection to the chat as ONE chip · true when the composer took it. */
export function attachSelectionChipScript(detail: { text: string; url: string; kind: string }): string {
  return `(() => !window.dispatchEvent(new CustomEvent('elanous:browser-selection', { cancelable: true, detail: ${JSON.stringify(detail)} })))()`;
}

/** Script run in the app page (PWA): append `text` to the chat input (React-controlled textarea) · true when it landed. */
export function appendToChatInputScript(text: string): string {
  return `(() => {
    const ta = Array.from(document.querySelectorAll('textarea')).find((t) => !t.disabled && t.offsetParent !== null);
    if (!ta) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    const next = (ta.value ? ta.value.replace(/\\s*$/, '') + '\\n\\n' : '') + ${JSON.stringify(text)};
    setter.call(ta, next);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    return true;
  })()`;
}

/** A mark of everything a person could notice in words and controls, also below the lines that a snapshot writes out. Which control has the
 *  focus is no change. '' = an empty page, on its way to the next one. Undefined: the page could not be read this way, so nothing is said about it. */
export async function pageContentMark(cdp: Cdp): Promise<string | undefined> {
  interface Tree { frame: { id: string; url?: string }; childFrames?: Tree[] }
  const top = (await cdp('Page.getFrameTree')).frameTree as Tree | undefined;
  const origin = (url: string | undefined) => { try { return new URL(url ?? '').origin; } catch { return 'null'; } };
  const mark = createHash('sha256');
  let lines = 0, content = 0;
  const add = async (tree: Tree | undefined, main: boolean): Promise<void> => {
    if (!main && ![origin(top?.frame.url), 'null'].includes(origin(tree?.frame.url))) return; // an advert in a frame of another site
    mark.update(`\n${tree?.frame.url ?? ''}`);
    const { nodes } = await cdp('Accessibility.getFullAXTree', main ? {} : { frameId: tree!.frame.id }) as { nodes?: AxNode[] };
    for (const node of nodes ?? []) {
      if (node.ignored || node.role?.value === 'InlineTextBox') continue;
      const flags = (node.properties ?? []).filter(({ name }) => ['checked', 'disabled', 'expanded', 'selected', 'pressed'].includes(name)).map(({ name, value }) => `${name}=${String(value?.value)}`);
      mark.update(`\n${[node.role?.value, node.name?.value, (node as { value?: { value?: unknown } }).value?.value, ...flags].map(String).join('\0')}`);
      lines += 1;
      if (node.role?.value !== 'RootWebArea') content += 1;
    }
    for (const child of tree?.childFrames ?? []) {
      // A frame that goes away while it is read is left out alone; the rest of the page still counts.
      await add(child, false).catch((err) => { if (err instanceof BrowserActionError && err.code === 'handed-off') throw err; });
    }
  };
  await add(top, true);
  if (lines === 0) return undefined;
  return content ? mark.digest('hex') : '';
}

/** Bounded page-only changes. Field values stay suppressed by the snapshot reader. */
export async function browserChangeReceipt(cdp: Cdp, limits: Pick<ActionLimits, 'snapshotMaxLines' | 'snapshotLineChars'>): Promise<{ trust: 'untrusted'; changes: string[]; changesTruncated: boolean; form?: string[] }> {
  const before = browserSnapshotText(cdp);
  const after = await snapshotAction(cdp, limits);
  // The words «Lines 1–400 of 7,928» are ours: they are no change of the page.
  const pageLines = (text: string) => text.split('\n').filter(line => line && !PART_LINE.test(line));
  const oldLines = pageLines(before ?? '');
  const newLines = pageLines(after.snapshot);
  const oldSet = new Set(oldLines); const newSet = new Set(newLines);
  const removed = oldLines.filter(line => !newSet.has(line)).map(line => `removed: ${line}`), added = newLines.filter(line => !oldSet.has(line)).map(line => `added: ${line}`);
  const max = interactionPolicy.delta_max_lines;
  // When the list is cut, what came keeps its half: what went away alone says nothing about the new page.
  const changes = [...removed.length + added.length > max ? removed.slice(0, max - Math.min(added.length, Math.ceil(max / 2))) : removed, ...added];
  return { trust: 'untrusted', changes: changes.slice(0, max), changesTruncated: removed.length + added.length > max || after.truncated, ...await formFields(expression => evaluateValue(cdp, expression)) };
}

/** Unknown surfaces (including canvas) stay behind the same decision-card gate. */
export async function dragAction(cdp: Cdp, args: { position?: unknown; to?: unknown }, limits: TargetActions): Promise<Record<string, unknown>> {
  const start = await backendForPosition(cdp, args.position);
  const end = await backendForPosition(cdp, args.to);
  if (start.backendNodeId !== end.backendNodeId) throw new BrowserActionError('refused', 'Drag must stay inside its starting element. Hand the tab to the person.');
  // A drag is never assumed to be navigation. The ordinary pinned card captures the exact element.
  const target = referenceCdp(cdp, start.backendNodeId);
  const at = await locate(target, '__elanous_backend_ref__', 0, realSleep, Date.now, false);
  if (at.download || (at.href !== undefined && !permitsNavigation(at.page ?? '', at.href))) throw new BrowserActionError('refused', handoffRequired);
  if (at.type === 'password' || at.secret) throw new BrowserActionError('refused', 'Hand the password field to the person.');
  if (!limits.confirmPinned) throw new BrowserActionError('refused', 'Dragging requires a decision card. Hand the tab to the person.');
  const cursor = await previewTarget(limits, 'click', { ...at, ...start.point }, true);
  await backendForPosition(cdp, args.position);
  await limits.beforeDispatch?.(); await limits.beforeConfirm?.();
  const pending = await pinBrowserClick(limits.confirmationCdp ? referenceCdp(limits.confirmationCdp, start.backendNodeId) : target, '__elanous_backend_ref__', false, async () => { await limits.beforeDispatch?.(); await limits.beforeConfirm?.(); limits.beforeInput?.(); }, limits.approvalLocale, limits.creditPressWords, async signal => {
    signal?.throwIfAborted();
    const currentStart = await backendForPosition(cdp, args.position);
    const currentEnd = await backendForPosition(cdp, args.to);
    if (currentStart.backendNodeId !== start.backendNodeId || currentEnd.backendNodeId !== start.backendNodeId) return { ok: false, code: 'confirmation-changed' };

    const steps = interactionPolicy.drag_steps;
    for (let step = 1; step < steps; step++) {
      const from = args.position as { x: number; y: number }; const to = args.to as { x: number; y: number };
      const sample = await backendForPosition(cdp, { x: from.x + (to.x - from.x) * step / steps, y: from.y + (to.y - from.y) * step / steps });
      if (sample.backendNodeId !== start.backendNodeId) throw new BrowserActionError('refused', 'Drag must stay inside its starting element. Hand the tab to the person.');
    }
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start.point });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...start.point, button: 'left', buttons: 1, clickCount: 1 });
    try {
      for (let step = 1; step <= steps; step++) {
        signal?.throwIfAborted(); limits.beforeInput?.();
        await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.point.x + (end.point.x - start.point.x) * step / steps, y: start.point.y + (end.point.y - start.point.y) * step / steps, button: 'left', buttons: 1 });
      }
    } finally { await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end.point, button: 'left', buttons: 0, clickCount: 1 }); }
    return { ok: true, dragged: true };
  });
  pending.summary.button = `${browserApprovalWords('Drag', limits.approvalLocale)} (${start.point.x}, ${start.point.y}) → (${end.point.x}, ${end.point.y}): ${pending.summary.button}`;
  return { ...cursor, confirmation: await limits.confirmPinned('click', '__elanous_backend_ref__', at, pending) };
}

export async function ensureBrowserChangeBaseline(cdp: Cdp, limits: Pick<ActionLimits, 'snapshotMaxLines' | 'snapshotLineChars'>): Promise<void> {
  if (browserSnapshotText(cdp) === undefined) await snapshotAction(cdp, limits);
}
