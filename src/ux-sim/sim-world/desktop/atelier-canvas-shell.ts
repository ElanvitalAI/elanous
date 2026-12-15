import { mock } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import config from '../../../../graphs/policies/atelier-canvas.yaml';
import { canvasWindow } from '../../../../apps/desktop/src/atelier-canvas/canvas-window.js';
import type { Snapshot } from '../../../../apps/desktop/src/atelier-canvas/canvas-view.js';
import { t } from '../../../../apps/desktop/src/booth-studio/booth-strings.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import { layout } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import type { SimWorldScenario } from '../types.js';

const requireHere = createRequire(import.meta.url);
const htmlPath = resolve(import.meta.dir, '../../../../apps/desktop/src/atelier-canvas/canvas.html');
const preloadPath = requireHere.resolve('../../../../apps/desktop/src/atelier-canvas/canvas-preload.ts');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const glb = Buffer.from('glTF\u0002\0\0\0\x30\0\0\0\u001c\0\0\0JSON{"asset":{"version":"2.0"}} ');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CANVAS-SHELL',
  title: 'Seat generation, cancellation, selected retry and credit refusal',
  async run(ctx) {
    const failures: string[] = [];
    function check(name: string, actual: unknown, expected: unknown) {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(name);
    }
    const dir = mkdtempSync(join(tmpdir(), 'canvas-sim-'));
    const seats = join(dir, 'seats.json');
    const released = Promise.withResolvers<void>();
    const { window, document, Event } = parseHTML(readFileSync(htmlPath, 'utf8'));
    const root = document.getElementById('canvas')!;
    // linkedom has no layout or pointer capture. Fit reads dimensions during mount.
    const create = document.createElement.bind(document);
    document.createElement = (tag: string) => {
      const node = create(tag);
      if (tag === 'main') {
        Object.defineProperties(node, {
          clientWidth: { value: config.window.width }, clientHeight: { value: config.window.height },
        });
        node.setPointerCapture = () => {};
      }
      return node;
    };
    const ipcMain = new EventEmitter();
    const ipcRendererEvents = new EventEmitter();
    const lifecycle = new EventEmitter();
    const mainFrame = { url: '' };
    const handledChannels: string[] = [];
    const handledActions: unknown[] = [];
    const stateChannels: string[] = [];
    let model: Snapshot['model'] | undefined;
    let pending: Promise<void> | undefined;
    let loaded: Promise<void> | undefined;
    const ipcRenderer = {
      send(channel: string, ...args: unknown[]) {
        const listeners = ipcMain.listeners(channel) as Array<(...a: unknown[]) => unknown>;
        if (!listeners.length) return;
        handledChannels.push(channel);
        handledActions.push(args[0]);
        pending = Promise.all(listeners.map(fn => Promise.resolve(fn({ sender: webContents, senderFrame: mainFrame }, ...args)))).then(() => undefined);
      },
      on(channel: string, listener: (event: unknown, ...args: unknown[]) => void) {
        ipcRendererEvents.on(channel, (event: unknown, ...args: unknown[]) => {
          stateChannels.push(channel);
          const payload = args[0] as Snapshot | undefined;
          if (payload && typeof payload === 'object' && 'model' in payload) model = payload.model;
          listener(event, ...args);
        });
      },
    };
    const contextBridge = {
      exposeInMainWorld(name: string, api: unknown) {
        Object.defineProperty(window, name, { value: api, configurable: true, writable: true });
      },
    };
    const webContents = Object.assign(new EventEmitter(), {
      mainFrame, setWindowOpenHandler() {},
      send(channel: string, ...args: unknown[]) {
        const cloned = args.map(arg => structuredClone(arg));
        ipcRendererEvents.emit(channel, { sender: ipcRenderer }, ...cloned);
      },
    });
    const savedGlobals = {
      window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
      document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
      location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    };
    function setGlobal(key: keyof typeof savedGlobals, value: unknown) {
      Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
    }
    mock.module('electron', () => ({ ipcRenderer, contextBridge }));
    setGlobal('window', window);
    setGlobal('document', document);
    class Window {
      webContents = webContents;
      on = lifecycle.on.bind(lifecycle);
      readonly preload: string;
      constructor(options?: { webPreferences?: { preload?: string } }) {
        this.preload = options?.webPreferences?.preload ?? '';
      }
      isDestroyed() { return false; }
      close() { lifecycle.emit('closed'); }
      loadFile(path: string) {
        loaded = Promise.resolve().then(() => {
          const url = pathToFileURL(path);
          mainFrame.url = url.href;
          setGlobal('location', url);
          delete requireHere.cache[this.preload];
          requireHere(this.preload);
          window.dispatchEvent(new Event('DOMContentLoaded'));
        });
        return loaded;
      }
    }
    const button = (key: string) => Array.from(root.querySelectorAll('header button'))
      .find(node => node.textContent === t('ko', 'canvas.' + key)) as HTMLButtonElement | undefined;
    function click(key: string) {
      const node = button(key);
      if (!node || node.disabled) throw new Error('Unavailable canvas button: ' + key);
      pending = undefined;
      node.click();
      if (!pending) throw new Error('Missing canvas IPC: ' + key);
      return pending;
    }
    function point(id: string, distance = 0) {
      const card = root.querySelector('article[data-id="' + id + '"]')!;
      for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
        card.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), {
          clientX: type === 'pointerdown' ? 0 : distance, clientY: 0,
        }));
      }
    }
    const output = (index: number) => join(dir, config.output_folder, model!.cards[index].output!.path!);
    const prompt = 'nurion ' + ctx.seed;
    let images = 0, jobs = 0, held = 0;
    const relay = Bun.serve({
      hostname: grant.relay.bind, port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/images')) {
          images++;
          check('prompt', (await request.json() as { prompt: string }).prompt, prompt);
          return Response.json({ data: [{ b64_json: png }] });
        }
        if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
        if (url.pathname.endsWith('/run')) {
          const body = await request.json() as { input: { image_b64: string } };
          check('PNG passed to 3D', body.input.image_b64, png);
          if (++jobs === 1) {
            // C3 inserts the brand panel card (7 cards total).
            check('running', model!.cards.map(c => c.state), ['done', 'done', 'running', 'queued', 'queued', 'queued', 'queued']);
            held++;
            request.signal.addEventListener('abort', () => { held--; released.resolve(); }, { once: true });
            check('progress DOM', !!root.querySelector('article[data-id="gen3d"].running progress'), true);
            await click('stop');
            await Promise.race([released.promise, Bun.sleep(studio.app_bridge.poll_ms)]);
            return new Response(null);
          }
          return Response.json({ output: { modelUrl: new URL('/result', url).href } });
        }
        if (url.pathname === '/result') return new Response(glb);
        return Response.error();
      },
    });
    try {
      writeFileSync(seats, JSON.stringify({ seats: [{ relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }] }));
      canvasWindow({
        BrowserWindow: Window, ipcMain, app: { getAppPath: () => dir, getPath: () => dir }, preload: preloadPath,
        locale: () => 'ko', session: () => ({ seatsPath: seats, badges: async () => [] }),
        thumbnail: (path: string) => 'data:image/png;base64,' + readFileSync(path, 'base64'),
      } as unknown as Parameters<typeof canvasWindow>[0])();
      await loaded;
      if (pending) await pending;
      check('preload init', [handledChannels[0], handledActions[0]], ['canvas:action', 'init']);
      check('preload state', [stateChannels[0], !!root.querySelector('header strong')], ['canvas:state', true]);
      const allButton = button('all');
      if (!model || !allButton) return { ok: false, diff: failures.join(', ') || 'Preload did not render initial canvas state' };
      check('empty', [model.prompt, allButton.disabled], ['', true]);
      const field = root.querySelector('textarea')!;
      field.value = prompt;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      if (model.prompt !== prompt) return { ok: false, diff: 'Prompt input did not reach canvas IPC' };
      await click('all');
      if (held) await Promise.race([released.promise, Bun.sleep(studio.app_bridge.poll_ms)]);
      check('released', [images, jobs, held, model.cards[2].state], [1, 1, 0, 'stopped']);
      check('stopped DOM', !!root.querySelector('article[data-id="gen3d"].stopped'), true);
      check('PNG', readFileSync(output(1), 'base64'), png);
      point('gen3d');
      check('selected', model.selected, 'gen3d');
      await click('selected');
      check('selected retry', [images, jobs, model.cards[2].state], [1, 2, 'done']);
      check('done DOM', !!root.querySelector('article[data-id="gen3d"].done img'), true);
      check('GLB', readFileSync(output(2)).equals(glb), true);
      check('pending', model.cards.filter(c => c.state === 'pending').map(c => c.kind), []);
      check('pending badges', Array.from(root.querySelectorAll('article.pending span'), n => n.textContent), []);
      const before = layout(model);
      point('image', config.card_width);
      const moved = layout(model);
      check('moved', moved !== before, true);
      root.querySelector<HTMLButtonElement>('button.cut')!.click();
      check('cut', layout(model) !== moved, true);
      await click('undo');
      check('undo cut', layout(model), moved);
      await click('undo');
      check('undo', layout(model), before);
      writeFileSync(seats, JSON.stringify({ seats: [] }));
      await click('all');
      check('refusal', [model.cards[1].state, model.cards[1].reason, model.cards[2].state],
        ['failed', studio.image.refusals['no-credit'].ko, 'queued']);
      check('preload channels', [
        handledChannels.length > 1 && handledChannels.every(c => c === 'canvas:action'),
        stateChannels.length > 1 && stateChannels.every(c => c === 'canvas:state'),
      ], [true, true]);
      return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
    } finally {
      lifecycle.emit('closed');
      released.resolve();
      await relay.stop(true);
      rmSync(dir, { recursive: true, force: true });
      for (const [key, desc] of Object.entries(savedGlobals)) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    }
  },
}];
