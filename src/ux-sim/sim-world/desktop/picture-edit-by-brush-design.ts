import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { createCanvas, type Canvas } from '@napi-rs/canvas';
import { createDesignBoard } from '../../../design/design-model.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import type { SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PICTURE-EDIT-BY-BRUSH-DESIGN', title: 'Design paints the sky and asks for evening light',
  async run(ctx) {
    const { parseHTML } = pwa('linkedom');
    const { createElement, act } = pwa('react');
    const { createRoot } = pwa('react-dom/client');
    const { DesignCanvasEditor } = pwa('./src/components/design/DesignCanvasEditor.tsx');
    const { window } = parseHTML('<html><body><div id="root"></div></body></html>');
    const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const descriptors = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    const values: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, IS_REACT_ACT_ENVIRONMENT: true };
    for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: values[name] });
    const create = window.document.createElement.bind(window.document);
    window.document.createElement = ((tag: string) => {
      const el = create(tag);
      if (tag === 'canvas') {
        let backing: Canvas | undefined;
        const get = () => backing ??= createCanvas((el as HTMLCanvasElement).width, (el as HTMLCanvasElement).height);
        (el as HTMLCanvasElement).getContext = (() => get().getContext('2d')) as never;
        (el as HTMLCanvasElement).toDataURL = () => get().toDataURL('image/png');
        el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 96, bottom: 96, width: 96, height: 96, x: 0, y: 0, toJSON() {} });
      }
      return el;
    }) as typeof window.document.createElement;
    const root = createRoot(window.document.getElementById('root'));
    try {
      const source = await sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 20, g: 40, b: 60, alpha: 1 } } }).png().toBuffer();
      const output = await sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 210, g: 90, b: 30, alpha: 1 } } }).png().toBuffer();
      const sourceUrl = `data:image/png;base64,${source.toString('base64')}`;
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const calls: string[] = [];
      const opts = { state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken: 'sim-token', noAuth: false }, imageGenerate: { vault: { root: ctx.universeRoot, label: 'sim', isSimulated: true }, openaiApiKey: () => 'sim-key', fetchFn: (async (_url: unknown, init: RequestInit) => {
        const form = init.body as FormData; calls.push(String(form.get('prompt'))); assert.ok(form.has('mask'));
        return Response.json({ data: [{ b64_json: output.toString('base64') }] });
      }) as unknown as typeof fetch } };
      const client = { fetchResponse: async (path: string, init: RequestInit) => {
        const headers = new Headers(init.headers); headers.set('authorization', 'Bearer sim-token');
        const response = await routeRequest(new Request(`http://localhost${path}`, { ...init, headers }), opts, {} as never, null, createDevProxyRuntimeRef());
        assert.ok(response); return response;
      } };
      const board = createDesignBoard({ id: 'picture', projectId: 'project', title: 'Picture', updatedAt: '2026-12-12T00:00:00Z', frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 96, height: 96, layers: [{ id: 'sky', name: 'Sky', kind: 'image', tokenRefs: {}, imageSrc: sourceUrl }] }] });
      await act(async () => { root.render(createElement(DesignCanvasEditor, { board, frameId: 'frame', applyClient: client, onSave: () => {} })); });
      const host = window.document.getElementById('root')!;
      const brush = host.querySelector('[data-el="design.picture.brush"]') as HTMLCanvasElement;
      assert.ok(brush); brush.width = 96; brush.height = 96;
      const pointer = (type: string, x: number, y: number) => { const event = new window.Event(type, { bubbles: true, cancelable: true }); Object.assign(event, { clientX: x, clientY: y, pointerId: 1 }); brush.dispatchEvent(event); };
      await act(async () => { pointer('pointerdown', 35, 20); pointer('pointermove', 60, 20); pointer('pointerup', 60, 20); });
      const input = host.querySelector('[data-el="design.picture.prompt"]') as HTMLInputElement; input.value = 'evening light';
      await act(async () => { input.closest('form')!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); await new Promise(resolve => setTimeout(resolve, 100)); });
      assert.deepEqual(calls, ['evening light']);
      const shown = host.querySelector('[data-el="design.canvas.preview-layer"][data-layer-id="sky"] img')?.getAttribute('src');
      assert.ok(shown && shown !== sourceUrl, 'edited image displayed');
      const pixels = await sharp(Buffer.from(shown.split(',')[1]!, 'base64')).ensureAlpha().raw().toBuffer();
      const pixel = (x: number, y: number) => [...pixels.subarray((y * 96 + x) * 4, (y * 96 + x) * 4 + 4)];
      assert.deepEqual(pixel(48, 20), [210, 90, 30, 255]);
      assert.deepEqual(pixel(48, 80), [20, 40, 60, 255]);
      ctx.recorder.event('design.brush', { prompt: calls[0], painted: pixel(48, 20), unpainted: pixel(48, 80) });
      return { ok: true };
    } finally {
      await act(async () => { root.unmount(); });
      for (const name of names) { const descriptor = descriptors.get(name); if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete (globalThis as unknown as Record<string, unknown>)[name]; }
    }
  },
}];
