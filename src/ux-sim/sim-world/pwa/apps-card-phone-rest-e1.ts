// A slow phone preview goes through the real card and frame, with only the file response delayed.
import { createRequire } from 'node:module';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-CARD-PHONE-REST-E1', title: 'A slow preview says it is waking',
  async run(ctx) {
    const globals = globalThis as Record<string, unknown>;
    const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const oldAct = globals.IS_REACT_ACT_ENVIRONMENT;
    let tree: any;
    try {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'ko-KR', userAgent: 'iPhone', platform: 'iPhone' } });
      globals.IS_REACT_ACT_ENVIRONMENT = true;
      const { createElement } = requirePwa('react');
      const { create, act } = requirePwa('react-test-renderer');
      const { ChatPageCard } = await import('../../../../apps/pwa/src/components/chat/blocks/ChatPageCard.js');
      let resolve!: (response: Response) => void;
      const response = new Promise<Response>(done => { resolve = done; });
      for (const file of ['apps/pwa/src/components/chat/blocks/ChatPageCard.tsx', 'apps/pwa/src/components/goal/MadeFileView.tsx']) ctx.recorder.event('product', { file, bytes: ctx.readProduct(file).length });
      await act(async () => { tree = create(createElement(ChatPageCard, { name: 'phone.html', load: () => response })); });
      if (!JSON.stringify(tree.toJSON()).includes('깨우는 중')) return simWorldFailure('C1: slow response did not show 깨우는 중');
      if (tree.root.findAllByType('iframe').length !== 0) return simWorldFailure('C1: blank iframe appeared before response');
      await act(async () => { resolve(new Response('<!doctype html><html><body>Ready</body></html>', { headers: { 'content-type': 'text/html' } })); });
      if (!JSON.stringify(tree.toJSON()).includes('깨우는 중')) return simWorldFailure('C1: waking disappeared before iframe load');
      const frames = tree.root.findAllByType('iframe');
      if (frames.length !== 1 || !frames[0].props.srcDoc.includes('Ready')) return simWorldFailure('C1: expected the real preview frame');
      if (!frames[0].props.className.includes('invisible')) return simWorldFailure('C1: unloaded frame is visible');
      await act(async () => { frames[0].props.onLoad(); });
      if (frames[0].props.className.includes('invisible')) return simWorldFailure('C1: loaded preview remains hidden');
      if (JSON.stringify(tree.toJSON()).includes('깨우는 중')) return simWorldFailure('C1: waking did not disappear after iframe load');
      if (tree.root.findAllByType('iframe').length !== 1) return simWorldFailure('C1: preview disappeared after load');
      if (tree.root.findAllByProps({ 'data-elanous-chat-page-save': true }).length !== 1) return simWorldFailure('E1: existing save control disappeared');
      ctx.recorder.event('check', { id: 'C1', delayedResponse: true, iframeLoad: true });
      ctx.recorder.event('check', { id: 'E1', saveControl: true });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally {
      if (tree) { const { act } = requirePwa('react-test-renderer'); await act(async () => tree.unmount()); }
      if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete globals.navigator;
      globals.IS_REACT_ACT_ENVIRONMENT = oldAct;
    }
  },
}];
