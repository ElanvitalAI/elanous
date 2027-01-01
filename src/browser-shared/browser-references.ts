import { browserApprovalWords } from './browser-approval-words.js';
import interactionPolicy from '../../graphs/policies/browser-page-interaction.yaml';
import type { Cdp } from './browser-agent-actions.js';
import { BrowserActionError } from './browser-action-error.js';

interface Entry { backendNodeId: number; document: string }
interface ReferenceState { entries: Map<string, Entry>; document?: string; generation: number; snapshot?: string }
const owners = new WeakMap<Cdp, object>();
const epochs = new WeakMap<object, number>();
const states = new WeakMap<object, ReferenceState>();
let serial = 0;
export const REFERENCE_SELECTOR = '__elanous_backend_ref__';

/** Ownership is supplied by the host, never by tool arguments. Drive wrappers share the tab's registry. */
export function bindBrowserReferenceOwner(cdp: Cdp, owner: object, epoch?: number): Cdp {
  if (epoch !== undefined) {
    const prior = epochs.get(owner);
    if (prior !== undefined && prior !== epoch) { states.delete(owner); pictures.delete(owner); }
    epochs.set(owner, epoch);
  }
  owners.set(cdp, owner);
  return cdp;
}
function state(cdp: Cdp): ReferenceState {
  const owner = owners.get(cdp) ?? cdp;
  let value = states.get(owner);
  if (!value) { value = { entries: new Map(), generation: 0 }; states.set(owner, value); }
  return value;
}
const stale = () => new BrowserActionError('refused', 'The reference is no longer available. Take a new snapshot.');
export async function documentIdentity(cdp: Cdp): Promise<string> {
  const result = await cdp('DOM.getDocument', { depth: 0 });
  const identity = (result.root as { backendNodeId?: number } | undefined)?.backendNodeId;
  if (!identity) throw stale();
  const tree = await cdp('Page.getFrameTree');
  const frame = (tree.frameTree as { frame?: { loaderId?: string; url?: string } } | undefined)?.frame;
  return JSON.stringify([identity, frame?.loaderId ?? '', frame?.url ?? '']);
}
export async function beginBrowserReferences(cdp: Cdp) {
  const registry = state(cdp);
  const document = await documentIdentity(cdp);
  const generation = ++registry.generation;
  const entries = new Map<string, Entry>();
  return {
    add(backendNodeId: number): string {
      const prior = [...registry.entries].find(([, entry]) => entry.document === document && entry.backendNodeId === backendNodeId);
      const ref = prior?.[0] ?? `e${++serial}`;
      entries.set(ref, { backendNodeId, document });
      return ref;
    },
    commit() {
      if (registry.generation !== generation) throw stale();
      registry.document = document;
      registry.entries = entries;
    },
  };
}
export async function backendForReference(cdp: Cdp, ref: unknown): Promise<number> {
  if (typeof ref !== 'string' || !/^e\d+$/.test(ref)) throw new BrowserActionError('bad-request', 'Use ref from the last snapshot, for example e12.');
  const entry = state(cdp).entries.get(ref);
  if (!entry || await documentIdentity(cdp) !== entry.document) throw stale();
  return entry.backendNodeId;
}

/** Runs the existing selector action expression with the exact backend element as `this`.
 * No selector is guessed and no node is placed in the page's mutable global namespace.
 * DOM.resolveNode receives the approval world's context as well, preserving isolated pinning.
 */
export function referenceCdp(cdp: Cdp, backendNodeId: number): Cdp {
  const ownWorld = async (): Promise<number> => {
    const tree = await cdp('Page.getFrameTree');
    const frameId = (tree.frameTree as { frame?: { id?: string } } | undefined)?.frame?.id;
    if (!frameId) throw stale();
    const world = await cdp('Page.createIsolatedWorld', { frameId, worldName: 'elanous-references', grantUniveralAccess: false });
    if (typeof world.executionContextId !== 'number') throw stale();
    return world.executionContextId;
  };
  const wrapped: Cdp = async (method, params = {}) => {
    if (method !== 'Runtime.evaluate') return cdp(method, params);
    const contextId = params.contextId ?? await ownWorld();
    const resolved = await cdp('DOM.resolveNode', { backendNodeId, executionContextId: contextId }).catch(error => {
      if (error instanceof BrowserActionError) throw error;
      throw stale();
    });
    const objectId = (resolved.object as { objectId?: string } | undefined)?.objectId;
    if (!objectId) throw stale();
    try {
      const expression = String(params.expression);
      const response = await cdp('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function () {
          const __elanousRefElement = this;
          const view = this.ownerDocument.defaultView;
          const origin = view.location.origin;
          if (!this.isConnected || (origin !== window.location.origin && !(origin === 'null' && view.location.href === 'about:blank' && view.top.location.origin === window.location.origin))) throw new Error('Take a new snapshot; foreign frame or detached element');
          return (${expression});
        }`,
        returnByValue: params.returnByValue, awaitPromise: params.awaitPromise,
        ...(params.throwOnSideEffect !== undefined ? { throwOnSideEffect: params.throwOnSideEffect } : {}),
      });
      if (response.exceptionDetails) throw stale();
      return response;
    } finally { await cdp('Runtime.releaseObject', { objectId }).catch(() => {}); }
  };
  withoutElement.set(wrapped, async (expression) => cdp('Runtime.callFunctionOn', { executionContextId: await ownWorld(), functionDeclaration: `function () { return (${expression}); }`, returnByValue: true }));
  return bindBrowserReferenceOwner(wrapped, owners.get(cdp) ?? cdp);
}
const withoutElement = new WeakMap<Cdp, (expression: string) => Promise<Record<string, unknown>>>();
/** Reads the world an element was pinned in, also after a press took that element out of the page. */
export const evaluateBeside = (cdp: Cdp, expression: string): Promise<Record<string, unknown>> =>
  withoutElement.get(cdp)?.(expression) ?? cdp('Runtime.evaluate', { expression, returnByValue: true });
export async function prepareBrowserTarget(cdp: Cdp, args: { selector?: unknown; ref?: unknown; position?: unknown }, allowPosition = false): Promise<{ cdp: Cdp; selector: string; backendNodeId?: number; point?: { x: number; y: number } }> {
  if (args.position !== undefined && !allowPosition) throw new BrowserActionError('bad-request', 'Pass exactly one of ref or selector.');
  if ([args.ref, args.selector, args.position].filter(value => value !== undefined).length !== 1) throw new BrowserActionError('bad-request', 'Pass exactly one of ref, selector or position.');
  if (args.position !== undefined) {
    const target = await backendForPosition(cdp, args.position);
    return { cdp: referenceCdp(cdp, target.backendNodeId), selector: REFERENCE_SELECTOR, ...target };
  }
  if (args.ref !== undefined) {
    const backendNodeId = await backendForReference(cdp, args.ref);
    return { cdp: referenceCdp(cdp, backendNodeId), selector: REFERENCE_SELECTOR, backendNodeId };
  }
  if (typeof args.selector !== 'string' || !args.selector.trim() || args.selector === REFERENCE_SELECTOR) throw new BrowserActionError('bad-request', 'selector must be a non-empty CSS selector');
  return { cdp, selector: args.selector };
}

/** Shared by normal probes, input and approval pinning, including open shadow roots. */
export const FIND_BROWSER_TARGET = `(selector, doc = document) => {
  if (selector === ${JSON.stringify(REFERENCE_SELECTOR)}) return typeof __elanousRefElement === 'undefined' ? null : __elanousRefElement;
  const search = (root) => {
    const match = root.querySelector(selector);
    if (match) return match;
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) { const found = search(element.shadowRoot); if (found) return found; }
      if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
        try { const child = element.contentDocument; if (child && (child.location.origin === document.location.origin || (child.location.href === 'about:blank' && child.defaultView.top.location.origin === document.location.origin))) { const found = search(child); if (found) return found; } } catch {}
      }
    }
    return null;
  };
  return search(doc);
}`;

export function browserSnapshotText(cdp: Cdp): string | undefined { return state(cdp).snapshot; }
export function rememberBrowserSnapshot(cdp: Cdp, text: string): void { state(cdp).snapshot = text; }

interface Picture { document: string; stamp: string; width: number; height: number; viewportWidth: number; viewportHeight: number }
const pictures = new WeakMap<object, Picture>();
const pictureOwner = (cdp: Cdp) => owners.get(cdp) ?? cdp;
const newPicture = () => new BrowserActionError('refused', 'The page moved or the screenshot expired. Take a new screenshot.');
async function pictureContext(cdp: Cdp): Promise<number> {
  const tree = await cdp('Page.getFrameTree');
  const frameId = (tree.frameTree as { frame?: { id?: string } } | undefined)?.frame?.id;
  if (!frameId) throw newPicture();
  const world = await cdp('Page.createIsolatedWorld', { frameId, worldName: 'elanous-cursor', grantUniveralAccess: false });
  if (typeof world.executionContextId !== 'number') throw newPicture();
  return world.executionContextId;
}
export async function pictureStamp(cdp: Cdp): Promise<{ stamp: string; viewportWidth: number; viewportHeight: number }> {
  const contextId = await pictureContext(cdp);
  const result = await cdp('Runtime.evaluate', { contextId, returnByValue: true, expression: `(() => {
    const key = '__elanousPictureRevision';
    if (!globalThis[key]) {
      const observed = new WeakSet();
      const holder = { revision: 0, observed };
      holder.observe = root => { if (!observed.has(root)) { observed.add(root); new MutationObserver(records => { if (records.some(record => !globalThis.elanousCursorHosts?.has(record.target) && (record.type !== 'childList' || [...record.addedNodes, ...record.removedNodes].some(node => !globalThis.elanousCursorHosts?.has(node))))) holder.revision++; }).observe(root, { subtree: true, childList: true, attributes: true, characterData: true }); } };
      Object.defineProperty(globalThis, key, { value: holder });
    }
    const holder = globalThis[key];
    const boxes = [];
    const walk = root => {
      holder.observe(root);
      for (const element of root.querySelectorAll('*')) {
        if (globalThis.elanousCursorHosts?.has(element)) continue;
        const r = element.getBoundingClientRect(); boxes.push([r.x, r.y, r.width, r.height]);
        if (boxes.length > ${interactionPolicy.screenshot_geometry_nodes}) throw new Error('Page geometry exceeds the screenshot safety limit');
        if (element.shadowRoot) walk(element.shadowRoot);
        if (element.tagName === 'IFRAME' || element.tagName === 'FRAME') {
          let doc;
          try {
            const child = element.contentDocument;
            if (child && (child.location.origin === location.origin || (child.location.href === 'about:blank' && child.defaultView.top.location.origin === location.origin))) doc = child;
          } catch {}
          if (doc) { boxes.push([doc.defaultView.scrollX, doc.defaultView.scrollY]); walk(doc); }
        }
      }
    };
    walk(document);
    return { stamp: JSON.stringify([location.href, innerWidth, innerHeight, scrollX, scrollY, globalThis.visualViewport?.scale, globalThis.visualViewport?.offsetLeft, globalThis.visualViewport?.offsetTop, holder.revision, boxes]), viewportWidth: innerWidth, viewportHeight: innerHeight };
  })()` });
  const value = (result.result as { value?: { stamp: string; viewportWidth: number; viewportHeight: number } })?.value;
  if (result.exceptionDetails || !value?.stamp) throw newPicture();
  value.stamp = JSON.stringify([await documentIdentity(cdp), value.stamp]);
  return value;
}
export async function rememberBrowserPicture(cdp: Cdp, dataB64: string, before?: { stamp: string; viewportWidth: number; viewportHeight: number }): Promise<void> {
  pictures.delete(pictureOwner(cdp));
  const header = Buffer.from(dataB64, 'base64');
  if (header.length < 24) return; // A non-PNG test/legacy capture cannot authorize coordinate input.
  const width = header.readUInt32BE(16); const height = header.readUInt32BE(20);
  if (!width || !height) return;
  if (!before) return;
  const stamp = await pictureStamp(cdp);
  if (stamp.stamp !== before.stamp) return;
  pictures.set(pictureOwner(cdp), { document: await documentIdentity(cdp), ...stamp, width, height });
}
export async function backendForPosition(cdp: Cdp, position: unknown): Promise<{ backendNodeId: number; point: { x: number; y: number } }> {
  const picture = pictures.get(pictureOwner(cdp));
  const p = position as { x?: unknown; y?: unknown } | undefined;
  if (!p || typeof p.x !== 'number' || typeof p.y !== 'number' || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new BrowserActionError('bad-request', 'position needs finite x and y in screenshot pixels.');
  if (!picture || await documentIdentity(cdp) !== picture.document || (await pictureStamp(cdp)).stamp !== picture.stamp) throw newPicture();
  if (p.x < 0 || p.y < 0 || p.x >= picture.width || p.y >= picture.height) throw new BrowserActionError('bad-request', 'Position is outside the screenshot.');
  const point = { x: p.x * picture.viewportWidth / picture.width, y: p.y * picture.viewportHeight / picture.height };
  const contextId = await pictureContext(cdp);
  const target = await cdp('Runtime.evaluate', { contextId, expression: `(() => {
    let x = ${point.x}; let y = ${point.y};
    let root = document;
    let __elanousPointTarget = root.elementFromPoint(x, y);
    for (;;) {
      if (!__elanousPointTarget) return null;
      if (__elanousPointTarget.shadowRoot) {
        const child = __elanousPointTarget.shadowRoot.elementFromPoint(x, y);
        if (child && child !== __elanousPointTarget) { __elanousPointTarget = child; continue; }
      }
      if (['IFRAME', 'FRAME'].includes(__elanousPointTarget.tagName)) {
        try {
          const doc = __elanousPointTarget.contentDocument;
          if (!doc || !(doc.location.origin === location.origin || (doc.location.href === 'about:blank' && doc.defaultView.top.location.origin === location.origin))) return null;
          const r = __elanousPointTarget.getBoundingClientRect(); x -= r.left + __elanousPointTarget.clientLeft; y -= r.top + __elanousPointTarget.clientTop;
          __elanousPointTarget = doc.elementFromPoint(x, y); continue;
        } catch { return null; }
      }
      return __elanousPointTarget;
    }
  })()` });
  const objectId = (target.result as { objectId?: string } | undefined)?.objectId;
  if (!objectId) throw new BrowserActionError('refused', 'Cannot identify this point or foreign frame. Hand the tab to the person.');
  try {
    const described = await cdp('DOM.describeNode', { objectId });
    const backendNodeId = (described.node as { backendNodeId?: number } | undefined)?.backendNodeId;
    if (!backendNodeId) throw newPicture();
    return { backendNodeId, point };
  } finally { await cdp('Runtime.releaseObject', { objectId }).catch(() => {}); }
}

const failures = new WeakMap<object, { page: string; counts: Map<string, number> }>();
export function browserFailureHint(owner: object, page: string, error: { code?: string; message?: string }, locale = 'en'): string {
  let history = failures.get(owner);
  if (!history || history.page !== page) { history = { page, counts: new Map() }; failures.set(owner, history); }
  const key = `${error.code ?? 'error'}:${error.message ?? ''}`;
  const count = (history.counts.get(key) ?? 0) + 1;
  if (history.counts.size >= interactionPolicy.failure_keys_per_page && !history.counts.has(key)) history.counts.clear();
  history.counts.set(key, count);
  const hint = count >= interactionPolicy.same_failure_limit ? 'Try another way or ask the person.'
    : /newTab: true/.test(error.message ?? '') ? 'Open the site in a new tab.'
    : /screenshot/i.test(error.message ?? '') ? 'Take a new screenshot.'
    : error.code === 'not-found' && /visible/i.test(error.message ?? '') ? 'Scroll the region into view, then take a new snapshot.'
    : /password|protected|handed.off|takeover|payment|person|decision card/i.test(`${error.code} ${error.message}`) ? 'Hand the tab to the person.'
    : 'Take a new snapshot.';
  return browserApprovalWords(hint, locale);
}

export function dropBrowserReferences(cdp: Cdp): void {
  const registry = state(cdp); registry.entries.clear(); registry.generation++;
}
