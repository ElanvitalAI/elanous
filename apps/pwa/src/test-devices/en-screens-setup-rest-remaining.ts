import { strict as assert } from 'node:assert';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { ConnectTokenCard } from '../components/settings/ConnectTokenCard';
import { renderToStaticMarkup } from 'react-dom/server';
import SettingsPage from '../app/settings/page';
import { DaemonProvider } from '../components/providers/DaemonProvider';
import { ThemeProvider } from '../components/providers/ThemeProvider';
import { NexusProvider } from '../nexus/hooks/use-nexus-context';
import type { SimWorldScenario } from '../../../../src/ux-sim/sim-world/types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-SETUP-REST-REMAINING',
  title: 'Connect token settings in English',
  async run(ctx) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en-US' } });
    let tree: ReturnType<typeof create> | undefined;
    try {
      const settings = renderToStaticMarkup(createElement(DaemonProvider, null, createElement(ThemeProvider, null, createElement(SettingsPage))));
      assert.match(settings, /Daemon connection/);
      assert.match(settings, /Connect a TimelyRouter provider/);
      assert.match(settings, /Auto uses the light default diagram theme/);
      assert.match(settings, /Paste a connect token created on another device/);
      const client = { mintConnectToken: async () => { throw new Error('offline'); } };
      await act(async () => { tree = create(createElement(NexusProvider, { client: client as never, children: createElement(ConnectTokenCard) })); });
      const text = () => JSON.stringify(tree!.toJSON());
      assert.match(text(), /Create a connect token for another device/);
      assert.match(text(), /Generate a bearer token to paste/);
      assert.doesNotMatch(text(), /[가-힣]/u);
      await act(async () => { tree!.root.findByProps({ 'data-testid': 'connect-token-generate' }).props.onClick(); });
      assert.match(text(), /Token generation failed/);
      assert.match(text(), /offline/);
      assert.doesNotMatch(text(), /[가-힣]/u);
      ctx.recorder.event('connect-token.english', { result: 'rendered and error checked' });
    } finally {
      if (tree) await act(async () => { tree!.unmount(); });
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
    return { ok: true };
  },
}];
