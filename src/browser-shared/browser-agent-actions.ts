// DESKTOP-BROWSER-AGENT-TOOLS — what an agent can do to the in-app browser page, as CDP calls over Electron's in-process
// `webContents.debugger` (no remote-debugging port, no Playwright). Pure over an injected `cdp(method, params)` so the
// rules (password fields refused, evaluate side-effect free, selector waits bounded) are tested without Electron.
// DESKTOP-BROWSER-ELEMENT-PICK — the picked element's description (selector · outerHTML snippet · box) is built here too.
// Shared by the desktop browser (apps/desktop) and the companion hub (src/browser-companion) — lives under src/ so the
// published package carries it (ELANOUS-BROWSER-EXT-COMPANION packaging P0 · 0.4.5).

import { pickDesignLines, type PickSource, type PickStyles } from './browser-element-pick.js';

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

/** Wait (bounded) for `selector`, scroll it into view, and return its viewport center + facts. */
async function locate(
  cdp: Cdp,
  selector: string,
  timeoutMs: number,
  sleep: (ms: number) => Promise<void>,
  now: () => number,
): Promise<{ x: number; y: number; tag: string; type: string; editable: boolean }> {
  const expression = `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const tag = el.tagName.toLowerCase();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, tag,
      type: (el.getAttribute('type') || '').toLowerCase(),
      editable: tag === 'input' || tag === 'textarea' || el.isContentEditable };
  })()`;
  const started = now();
  for (;;) {
    let found: { x: number; y: number; w: number; h: number; tag: string; type: string; editable: boolean } | null;
    try {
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

export async function clickAction(
  cdp: Cdp,
  args: { selector?: unknown },
  limits: Pick<ActionLimits, 'actionTimeoutMs'>,
  sleep = realSleep,
  now = Date.now,
): Promise<{ clicked: string; x: number; y: number }> {
  const selector = requireSelector(args.selector);
  const at = await locate(cdp, selector, limits.actionTimeoutMs, sleep, now);
  const base = { x: at.x, y: at.y, button: 'left', clickCount: 1 };
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mousePressed' });
  await cdp('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased' });
  return { clicked: selector, x: Math.round(at.x), y: Math.round(at.y) };
}

export async function typeAction(
  cdp: Cdp,
  args: { selector?: unknown; text?: unknown; clear?: unknown; submit?: unknown },
  limits: Pick<ActionLimits, 'actionTimeoutMs'>,
  sleep = realSleep,
  now = Date.now,
): Promise<{ typed: number; into: string; submitted: boolean }> {
  const selector = requireSelector(args.selector);
  if (typeof args.text !== 'string') throw new BrowserActionError('bad-request', 'text must be a string');
  const at = await locate(cdp, selector, limits.actionTimeoutMs, sleep, now);
  // Credentials never pass through an agent: a password field is for the person (or, later, the vault fill).
  if (at.type === 'password') throw new BrowserActionError('refused', 'typing into a password field is not allowed; ask the person to sign in');
  if (!at.editable) throw new BrowserActionError('bad-request', `${selector} is not a text field`);
  const clear = args.clear === true;
  await evaluateValue(cdp, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    el.focus();
    if (${clear}) {
      if ('select' in el && typeof el.select === 'function') el.select();
      else document.execCommand('selectAll');
    } else if ('value' in el && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(el.value.length, el.value.length); } catch {}
    }
    return true;
  })()`);
  if (args.text.length > 0) await cdp('Input.insertText', { text: args.text });
  const submit = args.submit === true;
  if (submit) {
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }
  return { typed: args.text.length, into: selector, submitted: submit };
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
): Promise<{ snapshot: string; lines: number; truncated: boolean }> {
  const res = await cdp('Accessibility.getFullAXTree', {});
  const nodes = (res.nodes as AxNode[] | undefined) ?? [];
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
  const out: string[] = [];
  let truncated = false;
  const visit = (node: AxNode, depth: number): void => {
    if (out.length >= limits.snapshotMaxLines) { truncated = true; return; }
    const role = typeof node.role?.value === 'string' ? node.role.value : '';
    const name = typeof node.name?.value === 'string' ? node.name.value.replace(/\s+/g, ' ').trim() : '';
    const keep = !node.ignored && role !== '' && !SKIP_ROLES.has(role) && !(role === 'StaticText' && name === '');
    let nextDepth = depth;
    if (keep) {
      const flags = (node.properties ?? [])
        .filter((p) => ['focused', 'checked', 'disabled', 'expanded', 'selected'].includes(p.name) && p.value?.value === true)
        .map((p) => p.name);
      let line = `${'  '.repeat(depth)}${role === 'StaticText' ? 'text' : role}${name ? ` "${name}"` : ''}${flags.length ? ` [${flags.join(',')}]` : ''}`;
      if (line.length > limits.snapshotLineChars) line = `${line.slice(0, limits.snapshotLineChars - 1)}…`;
      out.push(line);
      nextDepth = depth + 1;
    }
    if (FIELD_ROLES.has(role)) return;
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, nextDepth);
    }
  };
  for (const root of roots) visit(root, 0);
  return { snapshot: out.join('\n'), lines: out.length, truncated };
}

export async function screenshotAction(cdp: Cdp): Promise<{ mediaType: 'image/png'; dataB64: string }> {
  const res = await cdp('Page.captureScreenshot', { format: 'png' });
  if (typeof res.data !== 'string' || res.data === '') throw new BrowserActionError('eval-error', 'the page returned no screenshot');
  return { mediaType: 'image/png', dataB64: res.data };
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
