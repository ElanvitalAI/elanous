// The real listener with a phone's key, the real store, and the page's own pictures. Made up: the browser, which asks for an address without a key as every browser does.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { claimPhoneInvite, makePhoneInvite } from '../../../auth/phone-keys.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { chatWorld } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
// Loaded by path, as the other scenes do: the root type check must not reach into the web app's pages.
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/${file}`, import.meta.url)));
interface Node { type: unknown; props: Record<string, any>; findAll(test: (node: Node) => boolean): Node[] }

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OWN-PICTURE-ON-THE-PHONE',
  title: 'A picture of the chat is seen on a phone too: refused by its plain address, it is read with the key of the phone',
  async run(ctx) {
    const root = ctx.universeRoot, w = await chatWorld(root), was = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT, trees: { root: Node; unmount(): void }[] = [];
    const kept = ['window', 'document'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    try {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      const { ImageGallery } = page('components/chat/blocks/ImageGallery.tsx'), { PicturesWaiting } = page('components/chat/PicturesWaiting.tsx'), { uploadAttachment } = page('lib/upload-attachment.ts');
      const key = claimPhoneInvite(makePhoneInvite({ dir: root }).code, 'iPhone', { dir: root })!.key;
      const sent = await uploadAttachment({ baseUrl: w.own, token: key, file: new Blob(['a plan'], { type: 'image/png' }), filename: 'hand-drawing.png' }); assert.ok(sent.ok);
      const address = `${w.own.replace(/\/$/, '')}${sent.meta.downloadUrl}?auth=${encodeURIComponent(key)}`;
      assert.equal((await fetch(address)).status, 401, 'the computer takes no key inside an address');
      for (const [what, element] of [['in the conversation', createElement(ImageGallery, { images: [{ src: address, mediaType: 'image/*', alt: 'hand-drawing.png', attachment: true }] })],
        ['in the message box', createElement(PicturesWaiting, { files: [sent.meta], src: () => address, onDraw() {} })]] as const) {
        let tree!: { root: Node; unmount(): void }; await act(async () => { tree = create(element); }); trees.push(tree);
        const picture = () => tree.root.findAll((node) => node.type === 'img')[0]!;
        await act(async () => { picture().props.onError(); });
        for (let n = 0; n < 100 && !String(picture()?.props.src).startsWith('blob:'); n += 1) await act(async () => { await Bun.sleep(10); });
        assert.ok(String(picture()?.props.src).startsWith('blob:'), `seen ${what}`);
        assert.equal(await (await fetch(picture().props.src)).text(), 'a plan');
      }
      // A picture that came by «공유» or «캡처»: one press opens the drawing sheet on it. Only in a chat; without the phone editor the computer sheet is available.
      const { SharedCards } = page('components/share/SharedCards.tsx'), { DaemonContext } = page('components/providers/DaemonProvider.tsx');
      const asked: { src: string; name: string }[] = [], phone = Object.assign(new EventTarget(), { webkit: { messageHandlers: { elanousPhone: { postMessage() {} } } } });
      phone.addEventListener('elanous:draw-on-picture', (event) => { asked.push((event as CustomEvent).detail); });
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: phone });
      const daemon = { config: { baseUrl: w.own }, client: { fetchResponse: (path: string) => fetch(`${w.own.replace(/\/$/, '')}${path}`, { headers: { authorization: `Bearer ${key}` } }) } };
      const things = [{ kind: 'picture', title: 'A plan', file: { id: sent.meta.id, name: 'plan.png', type: 'image/png' } }];
      for (const [draws, sheet, offered] of [[true, true, true], [false, true, false], [true, false, true]] as const) {
        Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: { documentElement: { hasAttribute: () => sheet } } });
        let tree!: { root: Node; unmount(): void }; await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(SharedCards, { things, mine: true, draws }))); }); trees.push(tree);
        const button = (name: string) => tree.root.findAll((node) => node.type === 'button' && node.props['data-el'] === name)[0];
        for (let n = 0; n < 100 && !button('shared.large'); n += 1) await act(async () => { await Bun.sleep(10); });
        assert.ok(button('shared.large'), 'the picture is there');
        assert.equal(!!button('shared.draw'), offered, `drawing offered: in a chat ${draws}, with phone editor ${sheet}`);
        if (draws && sheet) await act(async () => { button('shared.draw')!.props.onClick(); });
      }
      assert.equal(asked.length, 1); assert.equal(asked[0]!.name, 'plan.png');
      assert.equal(await (await fetch(asked[0]!.src)).text(), 'a plan');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'OWN-PICTURE-ON-THE-PHONE'); }
    finally { for (const tree of trees) await act(async () => { tree.unmount(); }); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = was;
      for (const [name, one] of kept) if (one) Object.defineProperty(globalThis, name, one); else Reflect.deleteProperty(globalThis, name);
      await w.stop(); }
  },
}];
