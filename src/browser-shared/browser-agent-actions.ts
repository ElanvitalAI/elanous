// DESKTOP-BROWSER-AGENT-TOOLS — what an agent can do to the in-app browser page, as CDP calls over Electron's in-process
// `webContents.debugger` (no remote-debugging port, no Playwright). Pure over an injected `cdp(method, params)` so the
// rules (password fields refused, evaluate side-effect free, selector waits bounded) are tested without Electron.
// DESKTOP-BROWSER-ELEMENT-PICK — the picked element's description (selector · outerHTML snippet · box) is built here too.
// Shared by the desktop browser (apps/desktop) and the companion hub (src/browser-companion) — lives under src/ so the
// published package carries it (ELANOUS-BROWSER-EXT-COMPANION packaging P0 · 0.4.5).

import { estimateTokens } from '../tokens.js';
import { formAnnotation } from './browser-form.js';
import { permitsNavigation, handoffRequired } from './page-trust.js';
import { CLICK_KIND_EXPRESSION, decideReversibility, type ClickKind } from '../harness/browser-act-reversibility.js';
import type { CursorPreview, CursorStatus, CursorTarget } from './browser-agent-cursor.js';
import { pickDesignLines, type PickSource, type PickStyles } from './browser-element-pick.js';

export { backAction, forwardAction, reloadAction, agentTabs, refuseUnlessAgentTab } from './browser-agent-nav.js';
export { uploadAction } from './browser-upload.js';

export type Cdp = (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;

export class BrowserActionError extends Error {
  constructor(readonly code: 'not-found' | 'refused' | 'eval-error' | 'bad-request' | 'timeout' | 'human-space' | 'handed-off' | 'takeover-required' | 'no-credential' | 'consent-denied', message: string) {
    super(message);
  }
}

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
  beforeInput?: () => void;
  /** Recheck external safety state after selector waits and before input dispatch. */
  beforeDispatch?: () => Promise<void>;
}

const findTarget = `(selector, doc = document) => {
  const search = (page) => {
    const match = page.querySelector(selector);
    if (match) return match;
    for (const frame of page.querySelectorAll('iframe, frame')) {
      const child = frame.contentDocument;
      const found = child && search(child);
      if (found) return found;
    }
    return null;
  };
  return search(doc);
}`;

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
): Promise<CursorTarget & { type: string; editable: boolean; kind?: ClickKind; page?: string; href?: string; download?: boolean; vw?: number; vh?: number; same?: boolean }> {
  const expression = `(() => {
    const selector = ${JSON.stringify(selector)};
    const el = document.querySelector(${JSON.stringify(selector)}) || (${findTarget})(selector);
    if (!el) return null;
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
    const kind = ${CLICK_KIND_EXPRESSION};
    const label = (el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText || (tag === 'a' || tag === 'button' ? el.textContent : '') || el.getAttribute('placeholder') || selector).replace(/\\s+/g, ' ').trim();
    const link = el.closest('a[href],area[href]');
    // Native getter: a control named "action" shadows form.action and would never compare equal.
    const Form = el.ownerDocument.defaultView.HTMLFormElement;
    const formAction = (form) => form instanceof Form ? Object.getOwnPropertyDescriptor(Form.prototype, 'action').get.call(form) : undefined;
    const href = link?.href ?? (el.hasAttribute('formaction') && el.form ? el.formAction : formAction(el.form));
    return { href, download: link?.hasAttribute('download'), x, y, w: r.width, h: r.height, label, kind, page: location.href, vw: innerWidth, vh: innerHeight, same,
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
  if (!current || (at.mark && current.same !== true) || current.href !== at.href || current.download !== at.download || current.page !== at.page || current.kind !== at.kind || current.label !== at.label || current.type !== at.type || current.editable !== at.editable || current.x !== at.x || current.y !== at.y) {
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

export async function clickAction(
  cdp: Cdp,
  args: { selector?: unknown },
  limits: TargetActions,
  sleep = realSleep,
  now = Date.now,
): Promise<{ clicked?: string; x?: number; y?: number; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus; confirmation?: Record<string, unknown> }> {
  const selector = requireSelector(args.selector);
  const mark = limits.preview ? targetMark() : undefined;
  const at = { ...(await locate(cdp, selector, limits.actionTimeoutMs, sleep, now, true, mark ? { mark } : undefined)), mark };
  if (at.download || (at.href !== undefined && !permitsNavigation(at.page ?? '', at.href))) {
    throw new BrowserActionError('refused', handoffRequired);
  }
  const paused = !decideReversibility({ kind: at.kind, policy: 'navigation-only' }).allowed;
  if (paused && !limits.confirm) {
    throw new BrowserActionError('refused', 'This action requires a decision card. Hand the tab to the person to complete it.');
  }
  const cursor = await previewTarget(limits, 'click', at, paused);
  if (limits.preview) await assertSameTarget(cdp, selector, at, 'clicking', sleep, now);
  await limits.beforeDispatch?.();
  limits.beforeInput?.();
  if (paused) return { ...cursor, confirmation: limits.confirm?.('click', selector, at) };
  const base = { x: at.x, y: at.y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
  return { clicked: selector, x: Math.round(at.x), y: Math.round(at.y), ...cursor };
}

export async function typeAction(
  cdp: Cdp,
  args: { selector?: unknown; text?: unknown; clear?: unknown; submit?: unknown },
  limits: TargetActions,
  sleep = realSleep,
  now = Date.now,
): Promise<{ typed: number; into: string; submitted: boolean; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus; confirmation?: Record<string, unknown> }> {
  const selector = requireSelector(args.selector);
  if (typeof args.text !== 'string') throw new BrowserActionError('bad-request', 'text must be a string');
  const mark = limits.preview ? targetMark() : undefined;
  const at = { ...(await locate(cdp, selector, limits.actionTimeoutMs, sleep, now, true, mark ? { mark } : undefined)), mark };
  // Credentials never pass through an agent: a password field is for the person (or, later, the vault fill).
  if (at.type === 'password') throw new BrowserActionError('refused', 'typing into a password field is not allowed; ask the person to sign in');
  if (!at.editable) throw new BrowserActionError('bad-request', `${selector} is not a text field`);
  const submit = args.submit === true;
  if (submit && at.href !== undefined && !permitsNavigation(at.page ?? '', at.href)) {
    throw new BrowserActionError('refused', handoffRequired);
  }
  const paused = submit;
  if (paused && !limits.confirm) {
    throw new BrowserActionError('refused', 'Submitting requires a decision card. Hand the tab to the person to complete it.');
  }
  const cursor = await previewTarget(limits, 'type', at, paused);
  if (limits.preview) await assertSameTarget(cdp, selector, at, 'typing', sleep, now);
  await limits.beforeDispatch?.();
  limits.beforeInput?.();
  const clear = args.clear === true;
  const focused = await evaluateValue(cdp, `(() => {
    const el = (${findTarget})(${JSON.stringify(selector)});
    if (!el || el.type === 'password' || (!el.matches('input, textarea') && !el.isContentEditable)) return false;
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
  if (args.text.length > 0) await cdp('Input.insertText', { text: args.text });
  if (paused) return { ...cursor, typed: args.text.length, into: selector, submitted: false, confirmation: limits.confirm?.('type', selector, at) };
  if (submit) {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  return { typed: args.text.length, into: selector, submitted: submit, ...cursor };
}

/** Additional input primitives. These are shared building blocks; callers must enforce their own
 * page ownership, confirmation and receipt boundaries before exposing them as browser tools. */
export async function hoverAction(cdp: Cdp, args: Record<string, unknown>, limits: ActionLimits & { beforeInput?: () => void }): Promise<{ hovered: string }> {
  const selector = requireSelector(args.selector);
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
  const selector = requireSelector(args.selector);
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

export async function waitForPageAction(cdp: Cdp, args: Record<string, unknown>, limits: ActionLimits): Promise<{ matched: 'selector' | 'text' }> {
  const selector = args.selector === undefined ? undefined : requireSelector(args.selector);
  const text = args.text;
  if (text !== undefined && (typeof text !== 'string' || !text)) throw new BrowserActionError('bad-request', 'text must be non-empty');
  if (!selector && text === undefined) throw new BrowserActionError('bad-request', 'selector or text is required');
  const requested = args.timeoutMs === undefined ? limits.actionTimeoutMs : args.timeoutMs;
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested < 0) throw new BrowserActionError('bad-request', 'timeoutMs must be a non-negative number');
  const timeout = Math.min(requested, limits.actionTimeoutMs, 30000);
  const deadline = Date.now() + timeout;
  const expression = `(() => { const el = ${selector ? `(${findTarget})(${JSON.stringify(selector)})` : 'document.body'}; return !!el && ${text === undefined ? 'true' : `(el.innerText || '').includes(${JSON.stringify(text)})`}; })()`;
  do {
    if (await evaluateValue(cdp, expression)) return { matched: text === undefined ? 'selector' : 'text' };
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await realSleep(Math.min(POLL_MS, remaining));
  } while (true);
  throw new BrowserActionError('timeout', 'page condition was not met before the timeout');
}

export async function scrollAction(
  cdp: Cdp,
  args: { selector?: unknown },
  limits: TargetActions,
): Promise<{ scrolled: string; cursorPoint?: { x: number; y: number }; cursor?: CursorStatus }> {
  const selector = requireSelector(args.selector);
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
  args: { selector?: unknown } = {},
): Promise<{ trust: 'untrusted'; snapshot: string; lines: number; truncated: boolean; estimatedTokens: number; namedContentNodes: number }> {
  let backendNodeId: number | undefined;
  if (args.selector !== undefined) {
    const selector = requireSelector(args.selector);
    const doc = await cdp('DOM.getDocument', {});
    let match: Record<string, unknown>;
    try {
      match = await cdp('DOM.querySelector', { nodeId: (doc.root as { nodeId: number }).nodeId, selector });
    } catch (error) {
      if (error instanceof BrowserActionError || (error instanceof Error && error.name === 'CompanionError' && (error as Error & { code?: string }).code !== 'extension-error')) throw error;
      throw new BrowserActionError('bad-request', 'Cannot resolve snapshot selector. Check the CSS selector and retry.');
    }
    if (!match.nodeId) throw new BrowserActionError('not-found', 'Snapshot region not found. Omit selector to inspect the page.');
    const described = await cdp('DOM.describeNode', { nodeId: match.nodeId });
    backendNodeId = (described.node as { backendNodeId?: number } | undefined)?.backendNodeId;
    if (!backendNodeId) throw new BrowserActionError('not-found', 'Snapshot region is no longer available. Retry the snapshot.');
  }
  const res = await cdp('Accessibility.getFullAXTree', {});
  const nodes = (res.nodes as AxNode[] | undefined) ?? [];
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
  const out: Array<string | Promise<string>> = [];
  let truncated = false;
  let namedContentNodes = 0;
  const visit = (node: AxNode, depth: number): void => {
    if (out.length >= limits.snapshotMaxLines) { truncated = true; return; }
    const role = typeof node.role?.value === 'string' ? node.role.value : '';
    const name = typeof node.name?.value === 'string' ? node.name.value.replace(/\s+/g, ' ').trim() : '';
    const keep = !node.ignored && role !== '' && !SKIP_ROLES.has(role) && !(role === 'StaticText' && name === '');
    let nextDepth = depth;
    if (keep) {
      if (name && !['RootWebArea', 'WebArea', 'document'].includes(role)) namedContentNodes++;
      const flags = (node.properties ?? [])
        .filter((p) => ['focused', 'checked', 'disabled', 'expanded', 'selected'].includes(p.name) && p.value?.value === true)
        .map((p) => p.name);
      const format = (prefix = '') => {
        const line = `${'  '.repeat(depth)}${prefix}${role === 'StaticText' ? 'text' : role}${name ? ` "${name}"` : ''}${flags.length ? ` [${flags.join(',')}]` : ''}`;
        return line.length > limits.snapshotLineChars ? `${line.slice(0, limits.snapshotLineChars - 1)}…` : line;
      };
      out.push(FIELD_ROLES.has(role) && node.backendDOMNodeId
        ? formAnnotation(cdp, node.backendDOMNodeId, node.nodeId, name).then(format)
        : format());
      nextDepth = depth + 1;
    }
    if (FIELD_ROLES.has(role)) return;
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, nextDepth);
    }
  };
  for (const root of roots) visit(root, 0);
  const lines = await Promise.all(out);
  const snapshot = lines.join('\n');
  return { trust: 'untrusted', snapshot, lines: lines.length, truncated, estimatedTokens: estimateTokens(snapshot), namedContentNodes };
}

export async function screenshotAction(cdp: Cdp): Promise<{ mediaType: 'image/png'; dataB64: string }> {
  const res = await cdp('Page.captureScreenshot', { format: 'png' });
  if (typeof res.data !== 'string' || res.data === '') throw new BrowserActionError('eval-error', 'the page returned no screenshot');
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
  const html = el.outerHTML;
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
