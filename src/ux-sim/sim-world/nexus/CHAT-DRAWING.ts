// The whole chat page with its message box, its way up for files and the real store of attachments. Made up: the phone app around the page with its drawing sheet,
// the network between page and store, and the AI, which only writes down what reaches it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { saveAttachmentBlob } from '../../../boot/attachment-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
// Loaded by path, as the other scenes do: the root type check must not reach into the web app's pages.
const page = (file: string) => pwa(fileURLToPath(new URL(`../../../../apps/pwa/src/components/${file}`, import.meta.url)));

interface Node { type: unknown; props: Record<string, any>; children: Array<Node | string>; findAll(test: (node: Node) => boolean): Node[] }
interface Wish { act: string; id: string; picture?: string; name?: string }
type Part = { type: string; text?: string; data?: string };
type Sent = { userText: string; userContent?: Part[] };
const b64 = (text: string) => Buffer.from(text).toString('base64');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-DRAWING',
  title: 'A drawing by hand, or marks on a picture, wait in the message box in their order, can be taken back, and go to the AI only when the person sends',
  async run(ctx) {
    const { DaemonContext } = page('providers/DaemonProvider.tsx'), { ChatLayout } = page('chat/ChatLayout.tsx');
    const wishes: Wish[] = [], turns: Sent[] = [], held: Array<() => void> = [], marks = new Set(['data-phone-app']), stored = new Map<string, string>();
    let hold = false, tree!: { root: Node; unmount(): void };
    const kept = ['window', 'document', 'fetch', 'IS_REACT_ACT_ENVIRONMENT'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
    const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    const memory = new Map<string, string>(), storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); }, removeItem: (key: string) => { memory.delete(key); } };
    const app = Object.assign(new EventTarget(), { sessionStorage: storage, localStorage: storage, location: { search: '' },
      webkit: { messageHandlers: { elanousPhone: { postMessage: (wish: Wish) => { wishes.push(wish); } } } } }) as EventTarget & { elanousDrawn?: (said: unknown) => boolean };
    const settle = () => act(async () => { for (let n = 0; n < 5; n += 1) await Bun.sleep(5); });
    const until = async (yes: () => boolean, what: string) => { for (let n = 0; n < 200; n += 1) { if (yes()) return; await settle(); } throw new Error(`not in time: ${what}`); };
    const all = (test: (node: Node) => boolean) => tree.root.findAll((node) => typeof node.type === 'string' && test(node));
    const named = (name: string) => all((node) => node.type === 'button' && node.props['aria-label'] === name);
    const press = async (node: Node | undefined, what: string) => { assert.ok(node, `there is a button: ${what}`); await act(async () => { node.props.onClick({ stopPropagation() {}, target: { closest: () => null } }); }); await settle(); };
    const drawButton = () => all((node) => 'data-elanous-draw' in node.props)[0];
    const row = () => all((node) => 'data-elanous-pictures-waiting' in node.props)[0]?.findAll((node) => node.type === 'img').map((node) => node.props.alt as string) ?? [];
    const drawn = (pictures: { data: string; kind: string }[] | null, more: object = {}) => act(async () => { assert.equal(app.elanousDrawn!({ id: wishes.at(-1)!.id, pictures, ...more }), true); });
    const pictures = (turn: Sent) => (turn.userContent ?? []).filter((part) => part.type === 'image').map((part) => Buffer.from(part.data!, 'base64').toString());
    try {
      put('IS_REACT_ACT_ENVIRONMENT', true); put('window', app);
      put('document', Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: { hasAttribute: (name: string) => marks.has(name) } }));
      put('fetch', async (url: unknown, init?: RequestInit) => {
        const place = new URL(String(url)).pathname;
        if (init?.method === 'POST' && place === '/v1/attachments') {
          if (hold) await new Promise<void>((go) => { held.push(go); });
          const form = await new Request('http://pc.invalid', { method: 'POST', body: init.body! }).formData();
          const saved = await saveAttachmentBlob({ blob: form.get('file') as Blob, filename: String(form.get('filename')), baseDir: join(ctx.universeRoot, 'attachments') });
          if (!saved.ok) return new Response(saved.reason, { status: 400 });
          stored.set(saved.entry.id, saved.entry.path);
          return Response.json({ ...saved.entry, downloadUrl: `/v1/attachments/${saved.entry.id}` });
        }
        const file = stored.get(place.split('/').at(-1)!);
        return file ? new Response(readFileSync(file), { headers: { 'content-type': 'image/png' } }) : Response.json({});
      });
      const client = { voiceWsUrl: () => '', voiceCost: async () => ({}), sessionStoreEventsUrl: () => '', connectAcp: () => { throw new Error('no ACP in this scene'); },
        fetchJson: async () => ({ messages: [] }), fetchResponse: async () => Response.json({ items: [], decisions: [], seats: [], messages: [] }), subscribeChatEvents: () => () => undefined, subscribeChatFeedbackEvents: () => () => undefined,
        promptStream: async (body: Sent) => { turns.push(body); return { sessionId: 'chat-1', text: 'seen', stopReason: 'end_turn' }; } };
      const open = () => act(async () => { tree = create(createElement(DaemonContext.Provider, { value: { client, config: { baseUrl: 'http://pc.invalid', token: '', provider: 'anthropic' }, sessionId: 'chat-1', setSessionId() {}, setConfig() {} } }, createElement(ChatLayout))); });

      // An app without the drawing sheet: nothing is offered that would do nothing.
      await open(); assert.equal(drawButton(), undefined); await act(async () => { tree.unmount(); });
      marks.add('data-phone-draw'); await open();

      // Two pages; the second is up first. They stand in their order, and nothing is sent.
      hold = true; await press(drawButton(), 'draw'); assert.deepEqual([wishes.at(-1)!.act, wishes.at(-1)!.picture], ['draw', undefined]);
      await drawn([{ data: b64('page one'), kind: 'drawing' }, { data: b64('page two'), kind: 'drawing' }]);
      await until(() => held.length === 2, 'both on their way'); held[1]!(); await until(() => row().length === 1, 'the second page'); held[0]!(); await until(() => row().length === 2, 'the first page'); hold = false;
      assert.deepEqual(row(), ['hand-drawing.png', 'hand-drawing-2.png']); assert.equal(turns.length, 0, 'nothing leaves before «send»');

      // A photo: its own bytes come to the sheet, the marked one takes its place, and the marks can be taken off again.
      await act(async () => { app.dispatchEvent(new Event('focus')); });
      const photo = await saveAttachmentBlob({ blob: new Blob(['photo'], { type: 'image/png' }), filename: 'roof.png', baseDir: join(ctx.universeRoot, 'attachments') }); assert.ok(photo.ok); stored.set(photo.entry.id, photo.entry.path);
      const box = tree.root.findAll((node) => typeof node.type === 'function' && typeof node.props.onAttached === 'function' && typeof node.props.onSubmit === 'function')[0]!;
      await act(async () => { box.props.onAttached([{ ...photo.entry, downloadUrl: `/v1/attachments/${photo.entry.id}` }]); });
      const pencil = () => all((node) => 'data-elanous-draw-on' in node.props).at(-1);
      await press(pencil(), 'pencil'); assert.equal(Buffer.from(wishes.at(-1)!.picture!, 'base64').toString(), 'photo');
      await drawn(null); await settle(); assert.deepEqual(row(), ['hand-drawing.png', 'hand-drawing-2.png', 'roof.png'], 'closed without a mark: as before');
      await press(pencil(), 'pencil'); await drawn([{ data: b64('photo with marks'), kind: 'marks' }]); await until(() => row().includes('hand-marks.png'), 'the marked photo');
      assert.deepEqual(row(), ['hand-drawing.png', 'hand-drawing-2.png', 'hand-marks.png']);
      await press(named('Take the marks off hand-marks.png')[0] ?? named('hand-marks.png의 표시 되돌리기')[0], 'take the marks off'); assert.equal(row().at(-1), 'roof.png');
      await press(pencil(), 'pencil'); await drawn([{ data: b64('photo with marks'), kind: 'marks' }]); await until(() => row().includes('hand-marks.png'), 'marked again');

      // Put earlier, and sent with words: the pictures reach the AI in that order, by themselves; the app forgets what it kept.
      await press(named('Move hand-marks.png forward')[0] ?? named('hand-marks.png 앞으로 옮기기')[0], 'forward'); assert.deepEqual(row(), ['hand-drawing.png', 'hand-marks.png', 'hand-drawing-2.png']);
      await act(async () => { await box.props.onSubmit('How could this be built?'); }); await until(() => turns.length === 1, 'the message');
      assert.deepEqual(pictures(turns[0]!), ['page one', 'photo with marks', 'page two']); assert.equal(wishes.at(-1)!.act, 'draw-over'); assert.deepEqual(row(), []);

      // «Send» on the sheet: one message at once. One drawing alone is no business card.
      await until(() => !!drawButton(), 'the box again'); await press(drawButton(), 'draw'); await drawn([{ data: b64('a plan'), kind: 'drawing' }], { send: true });
      await until(() => turns.length === 2, 'sent from the sheet'); assert.deepEqual(pictures(turns[1]!), ['a plan']);

      // A picture that already stands in the conversation: opened, drawn on, and the marked copy waits in the box.
      const shown = () => all((node) => node.type === 'img' && node.props.alt === 'hand-drawing.png' && !!node.props.src);
      await until(() => shown().length > 0, 'the own picture in the conversation');
      const opener = all((node) => node.type === 'button' && node.findAll((inner) => inner.type === 'img' && inner.props.alt === 'hand-drawing.png').length > 0).at(-1);
      await press(opener, 'the picture'); await press(all((node) => 'data-elanous-draw-answer' in node.props)[0], 'answer by drawing on it');
      assert.equal(Buffer.from(wishes.at(-1)!.picture!, 'base64').toString(), 'a plan'); await drawn([{ data: b64('a plan, changed'), kind: 'marks' }]);
      await until(() => row().length === 1, 'the changed plan waits'); assert.deepEqual(row(), ['hand-drawing.png'], 'a drawing that is drawn on stays a drawing'); assert.equal(turns.length, 2);

      // The app was put away while a drawing was begun, and the page is new: what it gives now is taken as well.
      await act(async () => { tree.unmount(); }); await open();
      await act(async () => { assert.equal(app.elanousDrawn!({ id: 'from-before', pictures: [{ data: b64('half made'), kind: 'drawing' }] }), true); }); await until(() => row().length === 1, 'the drawing from before'); assert.equal(turns.length, 2);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'CHAT-DRAWING'); }
    finally { hold = false; for (const go of held) go(); if (tree) await act(async () => { tree.unmount(); }); for (const [name, was] of kept) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); }
  },
}];
