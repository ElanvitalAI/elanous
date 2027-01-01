import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ScreenSettingsCards } from '../../../../apps/pwa/src/components/settings/ScreenSettingsCards.js';
import { createChatScreenEntry } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { DaemonHealthController } from '../../../../apps/pwa/src/lib/daemon-health.js';

const pwa = createRequire(join(process.cwd(), 'apps/pwa/package.json'));
const { createElement } = pwa('react');
const { create, act } = pwa('react-test-renderer');
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAC-SCREEN-SWITCH-HIDDEN-UNTIL-IT-WORKS',
  title: 'A Mac without chat screen control is not told to enable it',
  async run(ctx) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const previousAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel', language: 'en-US' } });
    try {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      let tree: ReturnType<typeof create>;
      await act(async () => { tree = create(createElement(ScreenSettingsCards, { desktop: true, daemonAvailable: true })); });
      if (tree!.toJSON() !== null) return simWorldFailure('Mac settings must contain zero screen control options');
      await act(async () => { tree!.unmount(); });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'Win32', language: 'en-US' } });
      await act(async () => { tree = create(createElement(ScreenSettingsCards, { desktop: true, daemonAvailable: true })); });
      if (tree!.toJSON() === null) return simWorldFailure('Windows permissions must remain available when the service answers');
      let available = true;
      const health = new DaemonHealthController({ health: async () => { throw new Error('service unavailable'); } }, value => { available = value; });
      await act(async () => { health.probe(); await Promise.resolve(); await Promise.resolve(); });
      await act(async () => { tree!.update(createElement(ScreenSettingsCards, { desktop: true, daemonAvailable: available })); });
      if (tree!.toJSON() !== null) return simWorldFailure('unanswered service must not expose screen control options');
      await act(async () => { tree!.unmount(); });
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'MacIntel', language: 'en-US' } });
      const service = createScreenEntryService({ platform: () => 'darwin', stateRoot: () => ctx.universeRoot });
      const gate = createChatScreenEntry({
        isDesktop: true, sessionId: 'mac',
        acp: { send: async (_method, params) => service.prepare({ sessionId: 'mac', isLocalDesktop: true, isOperator: true }, { app: String(params.app), say: String(params.say) }) },
        providers: { screen: 'local', voice: 'local' }, consent: { granted: () => false, grant() {} },
        askStart: async () => { throw new Error('unexpected approval'); }, confirm: async () => true,
        onCard: () => { throw new Error('unexpected card'); }, onMessage: () => {},
      });
      const result = await gate.submit({ text: 'write \"hello\" in notepad and save it', via: 'text' });
      ctx.recorder.event('mac-chat', { result });
      if (result.state !== 'ignored' || result.notice !== 'Elanous cannot control apps on this computer yet, so it answered here in the chat.')
        return simWorldFailure('Mac chat must not suggest enabling screen control', JSON.stringify(result));
      return { ok: true };
    } finally {
      if (previousAct) Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', previousAct);
      else Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      if (previous) Object.defineProperty(globalThis, 'navigator', previous);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  },
}];
