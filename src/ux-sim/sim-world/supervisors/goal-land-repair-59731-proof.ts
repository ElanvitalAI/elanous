import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { SimWorldScenario } from '../types.js';
import { DesignPictureBrush } from '../../../../apps/pwa/src/components/design/DesignPictureBrush';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const source = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX8AAAAASUVORK5CYII=';
const edited = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lX8AAAAASUVORK5CYIA=';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-59731-PROOF',
  title: 'Both picture brush doors preserve an unjoined paid picture',
  async run(ctx) {
    const { parseHTML } = pwa('linkedom');
    const { createElement, act } = pwa('react');
    const { createRoot } = pwa('react-dom/client');
    const { window } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    const globals = globalThis as unknown as Record<string, unknown>;
    const names = ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'IS_REACT_ACT_ENVIRONMENT'];
    const saved = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    for (const name of names.slice(0, -1)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: window[name] });
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const originalCreate = window.document.createElement.bind(window.document);
    window.document.createElement = (tag: string) => {
      const el = originalCreate(tag);
      if (tag === 'canvas') {
        el.getContext = () => ({ beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillRect() {}, clearRect() {} });
        el.toDataURL = () => 'data:image/png;base64,bWFzaw==';
        el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
      }
      return el;
    };
    const host = window.document.getElementById('root');
    const root = createRoot(host);
    try {
      for (const legacy of [true, false]) {
        const calls: Array<{ path: string; body: unknown }> = [];
        const changes: string[][] = [];
        const client = { async fetchResponse(path: string, init: RequestInit) {
          calls.push({ path, body: JSON.parse(String(init.body)) });
          return Response.json({ ok: true, composited: false, imageBase64: edited.split(',')[1] });
        } };
        const props = legacy
          ? { image: source, client, onChange: (before: string, after: string) => changes.push([before, after]) }
          : { source, client, onEdited: (after: string, before: string) => changes.push([before, after]) };
        await act(async () => { root.render(createElement(DesignPictureBrush, { ...props, key: String(legacy) })); });
        const canvas = host.querySelector('[data-el="design.picture.brush"]');
        assert.ok(canvas, 'brush is present');
        canvas.width = 100; canvas.height = 100;
        const pointer = new window.Event('pointerdown', { bubbles: true, cancelable: true });
        Object.assign(pointer, { clientX: 10, clientY: 20, pointerId: 1 });
        await act(async () => { canvas.dispatchEvent(pointer); });
        const input = host.querySelector('[data-el="design.picture.prompt"]');
        assert.ok(input);
        input.value = 'evening light';
        await act(async () => { input.closest('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
        assert.deepEqual(calls, [{ path: '/v1/image/edit', body: { prompt: 'evening light', sourceBase64: source.split(',')[1], maskBase64: 'bWFzaw==' } }]);
        assert.deepEqual(changes, []);
        const kept = host.querySelector('[data-el="design.picture.use-kept"]');
        assert.ok(kept, 'paid image is kept');
        await act(async () => { kept.dispatchEvent(new window.Event('click', { bubbles: true })); });
        assert.deepEqual(changes, [[source, edited]]);
        assert.equal(calls.length, 1);
      }
      ctx.recorder.event('picture.brush.both-doors', { legacy: true, current: true, requestsPerEdit: 1 });
      return { ok: true };
    } finally {
      await act(async () => { root.unmount(); });
      for (const name of names) {
        const descriptor = saved.get(name);
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globals[name];
      }
    }
  },
}];
