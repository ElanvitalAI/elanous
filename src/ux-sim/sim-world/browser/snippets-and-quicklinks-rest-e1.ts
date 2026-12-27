// Partial E1: the real desktop command palette must not intercept password-field shortcuts.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { DesktopCommandPalette } from '../../../../apps/pwa/src/components/shell/DesktopCommandPalette';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement, act } = requirePwa('react');
const { create } = requirePwa('react-test-renderer');
const { AppRouterContext } = requirePwa('next/dist/shared/lib/app-router-context.shared-runtime');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SNIPPETS-AND-QUICKLINKS-REST-E1',
  title: 'Password fields keep the command shortcut',
  async run(ctx) {
    const dom = new JSDOM('<!doctype html><body><input type="password"><input type="text"></body>', { url: 'https://app.example/app/chat/' });
    Object.defineProperty(dom.window.navigator, 'userAgent', { value: 'Electron/39' });
    const keys = ['window', 'document', 'navigator', 'HTMLElement', 'Event', 'CustomEvent', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    const wire: string[] = [];
    let tree: any;
    try {
      for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[key as keyof Window] });
      const client = new DaemonClient({ baseUrl: '', token: '', provider: '' });
      client.fetchJson = (async (path: string) => path === '/v1/projects' ? { projects: [] } : { needsYou: { ok: true, items: [] } }) as DaemonClient['fetchJson'];
      dom.window.open = ((url: string) => {
        wire.push(url);
        const id = Number(new URL(url).searchParams.get('id'));
        dom.window.dispatchEvent(new dom.window.CustomEvent('elanous:one-box', { detail: { id, sources: { history: [], bookmarks: [], tabs: [], commands: [], recipes: [] } } }));
        return null;
      }) as never;
      const provider = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'synthetic', setConfig() {}, setSessionId() {} };
      const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
      await act(async () => { tree = create(createElement(AppRouterContext.Provider, { value: router }, createElement(DaemonContext.Provider, { value: provider }, createElement(DesktopCommandPalette)))); });
      const password = dom.window.document.querySelector('input[type=password]')! as HTMLInputElement;
      password.focus();
      assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0, 'password focus opens no palette');
      password.value = 'synthetic';
      await act(async () => { password.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
      assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0, 'password input opens no palette');
      const host = dom.window.document.createElement('div');
      dom.window.document.body.appendChild(host);
      const shadowPassword = dom.window.document.createElement('input');
      shadowPassword.type = 'password';
      host.attachShadow({ mode: 'open' }).appendChild(shadowPassword);
      for (const field of [password, shadowPassword]) {
        field.focus();
        for (const key of ['k', 'j']) for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
          const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true, ...modifier });
          await act(async () => { field.dispatchEvent(event); });
          assert.equal(event.defaultPrevented, false, 'password shortcut is not intercepted');
          assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 0, 'password shortcut opens no palette');
          assert.equal(password.value, 'synthetic', 'password value stays unchanged');
          assert.equal(wire.length, 0, 'password shortcut loads no sources');
        }
      }
      const text = dom.window.document.querySelector('input[type=text]')! as HTMLInputElement;
      text.focus();
      const ordinary = new dom.window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
      await act(async () => { text.dispatchEvent(ordinary); });
      assert.equal(ordinary.defaultPrevented, true, 'ordinary shortcut remains intercepted');
      assert.equal(tree.root.findAllByProps({ role: 'dialog' }).length, 1, 'ordinary shortcut opens palette');
      assert.equal(wire.length, 1, 'ordinary shortcut loads sources');
      ctx.recorder.event('password-shortcut.check', { blockedPasswordShortcuts: 2, ordinaryPalette: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), String(error)); }
    finally {
      if (tree) await act(async () => tree.unmount());
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
      dom.window.close();
    }
  },
}];
