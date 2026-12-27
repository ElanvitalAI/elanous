import { prepareBrowserTarget, REFERENCE_SELECTOR } from './browser-references.js';
import { randomUUID } from 'node:crypto';
import { browserFilesPolicy } from './browser-files-policy.js';
import type { FileChooserEvent } from './browser-file-chooser.js';
import { exactFile, sameFile, type ConversationFile } from './browser-file-authority.js';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { BrowserActionError, type Cdp } from './browser-agent-actions.js';

export function uploadPath(path: string, roots: readonly string[], fs: { realpath(p: string): string; isFile(p: string): boolean }): { ok: true; path: string } | { ok: false; why: string } {
  if (typeof path !== 'string' || !path.trim()) return { ok: false, why: 'File path is empty.' };
  if (path.split(/[\\/]/).some(part => part === '.' || part === '..')) return { ok: false, why: 'Dot path segments are not allowed.' };
  const hidden = (p: string) => p.split(/[\\/]+/).some(part => part.startsWith('.') && part !== '.' && part !== '..');
  try {
    const requested = resolve(path);
    const actual = fs.realpath(requested);
    let hiddenPath = false;
    const allowed = roots.some(root => {
      try {
        const absoluteRoot = resolve(root);
        const realRoot = fs.realpath(absoluteRoot);
        const rel = relative(realRoot, actual);
        const requestedRel = relative(absoluteRoot, requested);
        const inside = (part: string) => part !== '' && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part);
        if (!inside(rel) || !inside(requestedRel)) return false;
        if (hidden(rel) || hidden(requestedRel)) { hiddenPath = true; return false; }
        return true;
      } catch { return false; }
    });
    if (!allowed) return { ok: false, why: hiddenPath ? 'Hidden files and folders are not allowed.' : 'File is outside the allowed folders.' };
    if (!fs.isFile(actual)) return { ok: false, why: 'Path is not a file.' };
    return { ok: true, path: actual };
  } catch {
    return { ok: false, why: 'File could not be read.' };
  }
}

export async function uploadAction(cdp: Cdp, args: { selector?: unknown; ref?: unknown; path: string }, roots: readonly string[],
  ask: (file: { path: string; bytes: number }) => Promise<void>, exact?: ConversationFile): Promise<{ uploaded: string; bytes: number }> {
  const prepared = await prepareUploadAction(cdp, args, roots, exact);
  await ask({ path: prepared.path, bytes: prepared.bytes });
  return prepared.run();
}
export async function prepareUploadAction(cdp: Cdp, args: { selector?: unknown; ref?: unknown; path: string; mode?: string }, roots: readonly string[], exact?: ConversationFile,
  hooks?: { chooser(listener: (event: FileChooserEvent) => void): () => void; signal?: AbortSignal; beforePress?: (press: { labels: string[]; action: string }) => Promise<void> }) {
  const original = cdp;
  const target = await prepareBrowserTarget(cdp, args);
  cdp = target.cdp;
  const fresh = async () => { if (args.ref !== undefined) await prepareBrowserTarget(original, args); };
  const checked = exact?.path === args.path && sameFile(exact) ? { ok: true as const, path: exact.path }
    : uploadPath(args.path, roots, { realpath: realpathSync, isFile: p => statSync(p).isFile() });
  if (!checked.ok) throw new BrowserActionError('refused', checked.why);
  // In a chat the attachment is named by its exact path. A terminal keeps the allowed folders: a link whose real file is inside one is fine.
  if (hooks && !exactFile(resolve(args.path))) throw new BrowserActionError('refused', 'File links are not allowed.');
  const identity = exact ?? exactFile(checked.path);
  if (!identity) throw new BrowserActionError('refused', 'The file path is not an ordinary file.');
  let bytes: number;
  try { bytes = statSync(checked.path).size; } catch { throw new BrowserActionError('refused', 'File could not be read.'); }
  const guarded = <T extends { run(): Promise<{ uploaded: string; bytes: number }> }>(step: T): T => ({ ...step, run: async () => { await fresh(); return step.run(); } });
  if (bytes > browserFilesPolicy.maxBytes) throw new BrowserActionError('refused', 'Upload size limit exceeded.');
  if (args.mode === 'drop') return guarded(await prepareDrop(cdp, target.selector, checked.path, bytes, identity));
  if (args.mode !== undefined && args.mode !== 'auto') throw new BrowserActionError('bad-request', 'Unknown upload mode.');
  // A node id dies with the next DOM.getDocument (a snapshot while the card is open); the backend id lives as long as the input.
  let backendNodeId: number;
  try { backendNodeId = await relatedFileInput(cdp, target.selector); }
  catch (error) {
    if (!hooks || !(error instanceof BrowserActionError) || !error.message.startsWith('Selector is not a file input.')) throw error;
    return guarded(await prepareChooser(cdp, target.selector, checked.path, bytes, hooks, identity));
  }
  return { path: checked.path, bytes, async run() {
    if (!sameFile(identity)) throw new BrowserActionError('refused', 'The attached file changed. Ask again.');
    await fresh();
    // A backend id also names an input that left the page. Look again: only the input the card was raised for gets the file.
    if (await relatedFileInput(cdp, target.selector).catch(() => 0) !== backendNodeId) throw new BrowserActionError('refused', 'The page changed while the question was open. No file was given.');
    await cdp('DOM.setFileInputFiles', { backendNodeId, files: [checked.path] });
    return { uploaded: checked.path, bytes };
  } };
}

/** Walk open roots and same-origin documents. A hidden input is a valid target, without activating its button. */
export async function relatedFileInput(cdp: Cdp, selector: string): Promise<number> {
  const result = await cdp('Runtime.evaluate', { expression: uploadTargetExpression(selector), returnByValue: false });
  const value = result.result as { objectId?: string; value?: { error?: string }; subtype?: string } | undefined;
  if (value?.value?.error) throw new BrowserActionError('refused', value.value.error);
  if (result.exceptionDetails) throw new BrowserActionError('refused', 'Upload target could not be inspected.');
  if (!value?.objectId || value.subtype === 'null') throw new BrowserActionError('not-found', 'Selector is not a file input. File input was not found.');
  try {
    if (value.subtype !== 'node') {
      const detail = await cdp('Runtime.callFunctionOn', { objectId: value.objectId, functionDeclaration: 'function(){return this.error || "Selector is not a file input."}', returnByValue: true });
      throw new BrowserActionError('refused', String((detail.result as { value?: unknown })?.value ?? 'Selector is not a file input.'));
    }
    const described = await cdp('DOM.describeNode', { objectId: value.objectId });
    const node = described.node as { backendNodeId?: number; nodeName?: string; attributes?: string[] } | undefined;
    const attrs = node?.attributes ?? [];
    if (node?.nodeName?.toLowerCase() !== 'input' || !attrs.some((v, i) => v.toLowerCase() === 'type' && attrs[i + 1]?.toLowerCase() === 'file')) {
      // Plain diagnostic objects are returned by value in a second read, never treated as a DOM input.
      const detail = await cdp('Runtime.callFunctionOn', { objectId: value.objectId, functionDeclaration: 'function(){return this.error || "Selector is not a file input."}', returnByValue: true });
      throw new BrowserActionError('refused', String((detail.result as { value?: unknown })?.value ?? 'Selector is not a file input.'));
    }
    if (!node.backendNodeId) throw new BrowserActionError('not-found', 'File input was not found.');
    return node.backendNodeId;
  } finally { await cdp('Runtime.releaseObject', { objectId: value.objectId }).catch(() => {}); }
}
export function uploadTargetExpression(selector: string, raw = false): string {
  return `(() => {
    const roots = [], visit = root => {
      roots.push(root);
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) visit(el.shadowRoot);
        if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
          try { if (el.contentDocument && (el.contentWindow.location.origin === location.origin || el.contentWindow.location.href === 'about:blank')) visit(el.contentDocument); } catch {}
        }
      }
    };
    visit(document);
    const targets = ${selector === REFERENCE_SELECTOR ? '[__elanousRefElement]' : `roots.flatMap(root => Array.from(root.querySelectorAll(${JSON.stringify(selector)})))`};
    if (targets.length !== 1) return { error: targets.length ? 'Multiple upload targets: ' + targets.map(el => el.id || el.name || el.tagName).join(', ') : 'File input was not found.' };
    const target = targets[0];
    ${raw ? 'return target;' : ''}
    if (target.tagName === 'INPUT' && target.type === 'file') return target;
    const gather = root => {
      const inputs = Array.from(root.querySelectorAll('input[type=file]'));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) inputs.push(...gather(el.shadowRoot));
      return inputs;
    };
    // The form an input belongs to, through open shadow roots. A picker outside a form never takes the input of one.
    const owner = el => { for (let at = el; at; at = at.getRootNode().host) { const own = at.form || at.closest('form'); if (own) return own; } return null; };
    const form = owner(target);
    let container = form || target.parentNode;
    while (container) {
      const inputs = gather(container).filter(el => owner(el) === form);
      if (inputs.length > 1) return { error: 'Multiple file inputs: ' + inputs.map(el => el.id || el.name || el.outerHTML).join(', ') };
      if (inputs.length === 1) return inputs[0];
      if (form || container.tagName === 'BODY') break;
      container = container.parentElement || container.host?.parentElement;
    }
    return { error: 'Selector is not a file input.' };
  })()`;
}

async function uploadElement(cdp: Cdp, selector: string): Promise<string> {
  const result = await cdp('Runtime.evaluate', { expression: uploadTargetExpression(selector, true), returnByValue: false });
  const value = result.result as { objectId?: string; subtype?: string; value?: { error?: string } } | undefined;
  if (value?.value?.error || !value?.objectId || value.subtype === 'null' || result.exceptionDetails) throw new BrowserActionError('not-found', value?.value?.error ?? 'Upload target was not found.');
  if (value.subtype !== 'node') {
    const detail = await cdp('Runtime.callFunctionOn', { objectId: value.objectId, functionDeclaration: 'function(){return this.error || "Upload target was not found."}', returnByValue: true });
    await cdp('Runtime.releaseObject', { objectId: value.objectId }).catch(() => {});
    throw new BrowserActionError('refused', String((detail.result as { value?: unknown })?.value ?? 'Upload target was not found.'));
  }
  return value.objectId;
}
async function prepareChooser(cdp: Cdp, selector: string, path: string, bytes: number,
  hooks: { chooser(listener: (event: FileChooserEvent) => void): () => void; signal?: AbortSignal; beforePress?: (press: { labels: string[]; action: string }) => Promise<void> }, exact?: ConversationFile) {
  const objectId = await uploadElement(cdp, selector);
  return { path, bytes, async run() {
    if (exact && !sameFile(exact)) throw new BrowserActionError('refused', 'The attached file changed. Ask again.');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let clear = () => {};
    let rejectWait: (error: Error) => void = () => {};
    const stopped = () => rejectWait(new BrowserActionError('refused', 'File selection stopped.'));
    try {
      const selected = new Promise<FileChooserEvent>((resolve, reject) => {
        rejectWait = reject;
        clear = hooks.chooser(resolve);
        timer = setTimeout(() => reject(new BrowserActionError('timeout', 'The button did not open a file selector.')), browserFilesPolicy.chooserTimeoutMs); // One approved press gets one short chooser window.
      });
      void selected.catch(() => {});
      hooks.signal?.addEventListener('abort', stopped, { once: true });
      hooks.signal?.throwIfAborted();
      if (hooks.beforePress) {
        const inspected = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){return {labels:[this.innerText,this.textContent,this.value,this.getAttribute("aria-label")].filter(Boolean).map(String),action:this.getAttribute("formaction") || this.form?.getAttribute("action") || this.getAttribute("href") || ""}}', returnByValue: true });
        if (inspected.exceptionDetails) throw new BrowserActionError('refused', 'The file button could not be verified.');
        const press = (inspected.result as { value?: { labels: string[]; action: string } } | undefined)?.value;
        if (!press) throw new BrowserActionError('refused', 'The file button could not be verified.');
        await hooks.beforePress(press);
      }
      await cdp('Page.setInterceptFileChooserDialog', { enabled: true });
      const pressed = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){ const doc=this.ownerDocument, prevent=e=>e.preventDefault(); doc.addEventListener("submit",prevent,true); try { doc.defaultView.HTMLElement.prototype.click.call(this); } finally { doc.removeEventListener("submit",prevent,true); } }', returnByValue: true });
      if (pressed.exceptionDetails) throw new BrowserActionError('refused', 'The file selector could not be opened.');
      const event = await selected;
      if (!event.backendNodeId || !event.frameId) throw new BrowserActionError('refused', 'The file selector could not be verified.');
      const tree = await cdp('Page.getFrameTree', {});
      type Frame = { frame?: { id?: string; url?: string }; childFrames?: Frame[] };
      const root = tree.frameTree as Frame | undefined;
      const origin = root?.frame?.url && new URL(root.frame.url).origin;
      const sameOrigin = (frame: Frame): boolean => (frame.frame?.id === event.frameId && !!frame.frame?.url && (frame.frame.url === 'about:blank' || new URL(frame.frame.url).origin === origin))
        || (frame.childFrames ?? []).some(sameOrigin);
      if (!root || !origin || !sameOrigin(root)) {
        await cdp('DOM.setFileInputFiles', { backendNodeId: event.backendNodeId, files: [] });
        throw new BrowserActionError('refused', 'The file selector belongs to another site.');
      }
      if (exact && !sameFile(exact)) throw new BrowserActionError('refused', 'The attached file changed. Ask again.');
      await cdp('DOM.setFileInputFiles', { backendNodeId: event.backendNodeId, files: [path] });
      return { uploaded: path, bytes };
    } finally {
      if (timer) clearTimeout(timer); clear(); hooks.signal?.removeEventListener('abort', stopped);
      await cdp('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      await cdp('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }, async dispose() { await cdp('Runtime.releaseObject', { objectId }).catch(() => {}); } };
}
async function prepareDrop(cdp: Cdp, selector: string, path: string, bytes: number, exact?: ConversationFile) {
  const objectId = await uploadElement(cdp, selector);
  return { path, bytes, async run() {
    if (exact && !sameFile(exact)) throw new BrowserActionError('refused', 'The attached file changed. Ask again.');
    const id = 'elanous-upload-' + randomUUID();
    let inputId: string | undefined;
    try {
      const created = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration: `function(id){const input=this.ownerDocument.createElement('input'); input.type='file'; input.hidden=true; input.id=id; this.ownerDocument.body.appendChild(input); return input;}`,
        arguments: [{ value: id }], returnByValue: false });
      inputId = (created.result as { objectId?: string } | undefined)?.objectId;
      if (!inputId) throw new BrowserActionError('refused', 'Drop staging failed.');
      await cdp('DOM.setFileInputFiles', { objectId: inputId, files: [path] });
      const result = await cdp('Runtime.callFunctionOn', { objectId, functionDeclaration: `function(input){const win=this.ownerDocument.defaultView; const data=new win.DataTransfer(); if(input.files.length!==1)throw Error('Expected one approved file'); data.items.add(input.files[0]); for(const name of ['dragenter','dragover','drop'])this.dispatchEvent(new win.DragEvent(name,{bubbles:true,cancelable:true,dataTransfer:data}));}`,
        arguments: [{ objectId: inputId }], returnByValue: true });
      if (result.exceptionDetails) throw new BrowserActionError('refused', 'The page did not accept the dropped file.');
      return { uploaded: path, bytes };
    } finally {
      if (inputId) {
        await cdp('Runtime.callFunctionOn', { objectId: inputId, functionDeclaration: 'function(){this.remove()}' }).catch(() => {});
        await cdp('Runtime.releaseObject', { objectId: inputId }).catch(() => {});
      }
      await cdp('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }, async dispose() { await cdp('Runtime.releaseObject', { objectId }).catch(() => {}); } };
}
