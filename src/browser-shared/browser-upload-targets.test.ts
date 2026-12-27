import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { prepareUploadAction, uploadTargetExpression } from './browser-upload.js';
import type { FileChooserEvent } from './browser-file-chooser.js';

test('target discovery crosses open shadows and same-origin frames, and names ambiguity', () => {
  const dom = new JSDOM('<div id="host"></div><iframe></iframe>', { url: 'https://model.invalid/', runScripts: 'outside-only' });
  try {
    const shadow = dom.window.document.querySelector('#host')!.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button id="choose">Choose</button><input hidden type="file" id="hidden">';
    expect(dom.window.eval(uploadTargetExpression('#choose'))).toBe(shadow.querySelector('input'));
    const second = dom.window.document.createElement('input'); second.type = 'file'; second.id = 'second'; shadow.appendChild(second);
    expect((dom.window.eval(uploadTargetExpression('#choose')) as { error?: string }).error).toContain('hidden, second');
    const frame = dom.window.document.querySelector('iframe')!.contentDocument!;
    frame.body.innerHTML = '<input type="file" hidden id="frame-photo">';
    expect(dom.window.eval(uploadTargetExpression('#frame-photo'))).toBe(frame.querySelector('input'));
    dom.window.document.body.innerHTML = '<form><button id="native" type="button">Photo</button></form><form><input type="file" id="unrelated"></form>';
    expect((dom.window.eval(uploadTargetExpression('#native')) as { error?: string }).error).toBe('Selector is not a file input.');
  } finally { dom.window.close(); }
});

test('a button outside a form never takes the file input of a form, in the page or in a shadow root', () => {
  const dom = new JSDOM('<button id="out">Photo</button><form><input type="file" id="cv"></form><div id="host"></div>', { url: 'https://model.invalid/', runScripts: 'outside-only' });
  try {
    const document = dom.window.document, find = (selector: string) => dom.window.eval(uploadTargetExpression(selector)) as { error?: string; id?: string };
    expect(find('#out').error).toBe('Selector is not a file input.');
    const shadow = document.querySelector('form')!.appendChild(document.createElement('div')).attachShadow({ mode: 'open' });
    shadow.innerHTML = '<button id="in">Photo</button><input type="file" id="mine">';
    expect(find('#out').error).toBe('Selector is not a file input.');
    document.querySelector('#cv')!.remove();
    expect(find('#in').id).toBe('mine');
    document.body.insertAdjacentHTML('beforeend', '<input type="file" hidden id="loose">');
    expect(find('#out').id).toBe('loose');
  } finally { dom.window.close(); }
});

test('one approved press intercepts the native chooser, supplies only its file, then turns interception off', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chooser-'));
  const path = join(root, 'speaker.png'); writeFileSync(path, 'photo');
  let listener: ((event: FileChooserEvent) => void) | undefined;
  let presses = 0, cleared = 0;
  const interception: unknown[] = [], deliveries: unknown[] = [];
  try {
    const cdp = async (method: string, p?: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate') return String(p?.expression).includes('return target;') ? { result: { objectId: 'button', subtype: 'node' } } : { result: { objectId: 'diagnostic' } };
      if (method === 'Runtime.callFunctionOn' && p?.objectId === 'diagnostic') return { result: { value: 'Selector is not a file input.' } };
      if (method === 'DOM.describeNode' && p?.objectId === 'diagnostic') throw Error('Not a DOM node');
      if (method === 'Page.setInterceptFileChooserDialog') interception.push(p?.enabled);
      if (method === 'Runtime.callFunctionOn' && String(p?.functionDeclaration).includes('click.call')) { presses++; listener?.({ backendNodeId: 7, frameId: 'main' }); }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', url: 'https://model.invalid/' } } };
      if (method === 'DOM.setFileInputFiles') deliveries.push(p);
      return {};
    };
    const ready = await prepareUploadAction(cdp, { selector: '#choose', path }, [root], undefined, { chooser: cb => { listener = cb; return () => { listener = undefined; cleared++; }; } });
    expect(presses).toBe(0); expect(deliveries).toHaveLength(0);
    await ready.run(); expect(presses).toBe(1); expect(interception).toEqual([true, false]); expect(cleared).toBe(1);
    expect(deliveries).toEqual([{ backendNodeId: 7, files: [realpathSync(path)] }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the file still goes in after the page was read again while the card was open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-late-')), path = join(root, 'speaker.png'); writeFileSync(path, 'photo');
  try {
    let reads = 0; const given: unknown[] = [];
    // Real Chrome: DOM.getDocument renews every node id; the backend id stays.
    const cdp = async (method: string, p?: Record<string, unknown>) => {
      if (method === 'DOM.getDocument') { reads++; return { root: { nodeId: 1 } }; }
      if (method === 'Runtime.evaluate') return { result: { objectId: 'input', subtype: 'node' } };
      if (method === 'DOM.describeNode') return { node: { backendNodeId: 7, nodeName: 'INPUT', attributes: ['type', 'file'] } };
      if (method === 'DOM.requestNode') return { nodeId: reads * 100 };
      if (method === 'DOM.setFileInputFiles') { if (p?.backendNodeId !== 7 && p?.nodeId !== reads * 100) throw Error('Could not find node with given id'); given.push(p?.files); }
      return {};
    };
    const ready = await prepareUploadAction(cdp, { selector: '#photo', path }, [root]);
    await cdp('DOM.getDocument');
    await ready.run(); expect(given).toEqual([[realpathSync(path)]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('drop-only page receives one File through real drop dispatch and the staging input is removed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'drop-'));
  const path = join(root, 'speaker.png'); writeFileSync(path, 'photo');
  const dom = new JSDOM('<div id="drop"></div>', { url: 'https://model.invalid/', runScripts: 'outside-only' });
  // 출처: #55711 counters of the simulated page
  const objects = new Map<string, unknown>(); let next = 0, files = 0;
  const received: string[] = [];
  const win = dom.window;
  class DataTransfer { files: File[] = []; items = { add: (file: File) => { this.files.push(file); } }; }
  class DragEvent extends win.Event { dataTransfer: DataTransfer; constructor(type: string, options: EventInit & { dataTransfer: DataTransfer }) { super(type, options); this.dataTransfer = options.dataTransfer; } }
  Object.assign(win, { DataTransfer, DragEvent });
  dom.window.document.querySelector('#drop')!.addEventListener('drop', event => { received.push(...(event as unknown as DragEvent).dataTransfer.files.map(file => file.name)); });
  const result = (value: unknown, byValue?: unknown) => {
    if (byValue || value === undefined) return { result: { value } };
    const id = String(++next); objects.set(id, value); return { result: { objectId: id, subtype: 'node' } };
  };
  try {
    const cdp = async (method: string, p?: Record<string, unknown>) => {
      if (method === 'Runtime.evaluate') return result(win.eval(String(p?.expression)), p?.returnByValue);
      if (method === 'Runtime.callFunctionOn') {
        const fn = win.eval('(' + p?.functionDeclaration + ')') as (...args: unknown[]) => unknown;
        const args = (p?.arguments as Array<{ value?: unknown; objectId?: string }> | undefined)?.map(a => a.objectId ? objects.get(a.objectId) : a.value) ?? [];
        return result(fn.apply(objects.get(String(p?.objectId)), args), p?.returnByValue);
      }
      if (method === 'DOM.setFileInputFiles') { files++; Object.defineProperty(objects.get(String(p?.objectId)), 'files', { configurable: true, value: [new win.File(['photo'], 'speaker.png')] }); }
      return {};
    };
    const ready = await prepareUploadAction(cdp, { selector: '#drop', path, mode: 'drop' }, [root]);
    expect(received).toEqual([]); await ready.run(); expect(files).toBe(1); expect(received).toEqual(['speaker.png']);
    expect(dom.window.document.querySelector('input')).toBeNull();
  } finally { dom.window.close(); rmSync(root, { recursive: true, force: true }); }
});


test('a chat refuses a symlink; a terminal follows one only to a real file inside an allowed root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'upload-link-'));
  try {
    const photo = join(root, 'photo.png'), link = join(root, 'link.png'); writeFileSync(photo, 'photo'); symlinkSync(photo, link);
    let deliveries = 0;
    const cdp = async (method: string) => {
      if (method === 'Runtime.evaluate') return { result: { objectId: 'input', subtype: 'node' } };
      if (method === 'DOM.describeNode') return { node: { backendNodeId: 7, nodeName: 'INPUT', attributes: ['type', 'file'] } };
      if (method === 'DOM.setFileInputFiles') deliveries++;
      return {};
    };
    const chat = { chooser: () => () => {} };
    await expect(prepareUploadAction(cdp, { selector: '#photo', path: link }, [root], undefined, chat)).rejects.toThrow('File links are not allowed.');
    const away = mkdtempSync(join(tmpdir(), 'upload-away-')), secret = join(away, 'private.png'), out = join(root, 'out.png');
    try {
      writeFileSync(secret, 'private'); symlinkSync(secret, out);
      await expect(prepareUploadAction(cdp, { selector: '#photo', path: out }, [root])).rejects.toThrow('File is outside the allowed folders.');
    } finally { rmSync(away, { recursive: true, force: true }); }
    expect(deliveries).toBe(0);
    const ready = await prepareUploadAction(cdp, { selector: '#photo', path: link }, [root]);
    expect(ready.path).toBe(realpathSync(photo));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
