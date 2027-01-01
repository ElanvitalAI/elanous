// SimKit adapter mounts the shipped phone composer with a real authenticated daemon client.
import { strictEqual } from 'node:assert';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ChatInput } from './ChatInput';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DaemonClient } from '@/lib/daemon-client';
import { PhoneLook } from '@/lib/phone-look';
import { QuickTextAsk, QuickTextMove } from './QuickTextLines';
import { snippetKey } from './ChatSnippets';

async function bounded(promise: Promise<void>, label: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not complete`)), 2000); })]); } // wait-reason: missing product calls must fail the scene instead of hanging
  finally { if (timer) clearTimeout(timer); }
}

export async function verifyQuickTextChat(baseUrl: string, token: string, expected: string): Promise<void> {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalFrame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const originalAct = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  const input = { value: 'hello', selectionStart: 5, selectionEnd: 5, setSelectionRange() {}, focus() {} };
  const kept = new Map([[snippetKey('sig'), 'Kind regards'], [snippetKey('pw'), 'password=example123']]);
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem(key: string, value: string) { kept.set(key, value); }, removeItem(key: string) { kept.delete(key); } };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: input, cookie: '', documentElement: { hasAttribute: () => false }, querySelector: () => null } });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: storage, localStorage: storage, addEventListener() {}, removeEventListener() {} } });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  let tree: ReactTestRenderer | undefined;
  try {
    const client = new DaemonClient({ baseUrl, token, provider: '' });
    const daemon = { client, config: { baseUrl, token, provider: '' }, sessionId: null, setSessionId() {}, setConfig() {} };
    let listed!: () => void;
    const listDone = new Promise<void>(resolve => { listed = resolve; });
    let expanded!: () => void;
    const expansionDone = new Promise<void>(resolve => { expanded = resolve; });
    const fetchResponse = client.fetchResponse.bind(client);
    client.fetchResponse = async (path, init) => {
      const response = await fetchResponse(path, init);
      if (path === '/v1/quick/texts') listed();
      if (path === '/v1/quick/texts/expand' && String(init?.body).includes('"Ada"')) expanded();
      return response;
    };
    await act(async () => { tree = create(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(PhoneLook, { value: true }, createElement(ChatInput, { onSubmit() {} })))); });
    await act(async () => { await bounded(listDone, 'chat list'); });
    await act(async () => { tree!.root.findByType('textarea').props.onChange({ target: { value: 'hello' } }); });
    const box = () => tree!.root.findByType('textarea').props;
    const tab = async (word: string) => {
      Object.assign(input, { value: word, selectionStart: word.length, selectionEnd: word.length });
      await act(async () => { box().onChange({ target: { value: word } }); });
      let prevented = false;
      await act(async () => { box().onKeyDown({ key: 'Tab', shiftKey: false, currentTarget: input, preventDefault() { prevented = true; } }); });
      strictEqual(prevented, true, `chat consumes the Tab after «${word}»`);
    };
    const until = async (what: string, ready: () => boolean) => { for (let n = 0; n < 200 && !ready(); n++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); }); strictEqual(ready(), true, `expected ${what}`); }; // wait-reason: the real door answers over the network of this computer
    await tab('hello');
    await until('one field for the name to ask', () => tree!.root.findAllByType(QuickTextAsk).length === 1);
    strictEqual(tree!.root.findByType(QuickTextAsk).props.names.join(), 'name', 'the page asks the name itself');
    await act(async () => { tree!.root.findByType(QuickTextAsk).findByType('input').props.onChange({ target: { value: 'Ada' }, currentTarget: { value: 'Ada' }, nativeEvent: {} }); });
    await act(async () => { tree!.root.findByType(QuickTextAsk).findByType('form').props.onSubmit({ preventDefault() {} }); await bounded(expansionDone, 'chat expansion'); });
    await until('the text in the box', () => box().value === expected);

    // A text of this browser goes on working beside those of the computer, and moves only with the press.
    const onComputer = async () => (await (await fetchResponse('/v1/quick/texts')).json() as { texts: Array<{ word: string }> }).texts.map(row => row.word);
    const move = () => tree!.root.findByType(QuickTextMove);
    const press = (n: number) => act(async () => { move().findAllByType('button')[n]!.props.onClick({}); });
    await tab('sig');
    await until('the own text in the box', () => box().value === 'Kind regards');
    await until('the offer to move it', () => tree!.root.findAllByType(QuickTextMove).length === 1);
    strictEqual((await onComputer()).includes('sig'), false, 'nothing moved before the press');
    await press(0);
    await until('the offer gone after the move', () => tree!.root.findAllByType(QuickTextMove).length === 0);
    strictEqual((await onComputer()).includes('sig'), true, 'the moved text is on the computer');
    strictEqual(kept.has(snippetKey('sig')), false, 'the moved text is not kept twice');
    await tab('pw');
    await until('the offer for the second text', () => tree!.root.findAllByType(QuickTextMove).length === 1);
    await press(0);
    await until('the word about the vault', () => JSON.stringify(tree!.toJSON()).includes('/credentials'));
    strictEqual(kept.get(snippetKey('pw')), 'password=example123', 'a refused text stays where it was');
    await press(0); // «Close»: the only button now
    await tab('pw');
    await until('the refused text in the box', () => box().value === 'password=example123');
    strictEqual(tree!.root.findAllByType(QuickTextMove).length, 0, 'it is offered once');
  } finally {
    if (tree) await act(async () => { tree!.unmount(); });
    for (const [key, descriptor] of [['document', originalDocument], ['window', originalWindow], ['requestAnimationFrame', originalFrame], ['IS_REACT_ACT_ENVIRONMENT', originalAct]] as const) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
    }
  }
}
