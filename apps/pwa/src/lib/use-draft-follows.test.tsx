import { afterAll, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { useDraftFollows } from './use-draft-follows';

const names = ['IS_REACT_ACT_ENVIRONMENT', 'document', 'window', 'localStorage'], before = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
const set = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { configurable: true, writable: true, value }); };
afterAll(() => { for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });

test('the words of the chat that was open do not go to the chat that opens', async () => {
  const kept = new Map<string, string>(), quiet = { addEventListener() {}, removeEventListener() {} };
  const localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } };
  set('IS_REACT_ACT_ENVIRONMENT', true); set('localStorage', localStorage);
  set('document', { ...quiet, visibilityState: 'visible' }); set('window', { ...quiet, localStorage });
  const put: { chat: string; text: string }[] = [];
  const ask = async (path: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === 'PUT') { const said = JSON.parse(String(init.body)) as { text: string }; put.push({ chat: path.split('/').at(-2)!, text: said.text }); }
    return Response.json({ here: true, kept: true, draft: null });
  };
  let box = 'words for one';
  const Box = ({ chat, value }: { chat: string; value: string }): null => { useDraftFollows(chat, value, () => box, (text) => { box = text; }, ask); return null; };
  let tree!: ReturnType<typeof create>;
  await act(async () => { tree = create(<Box chat="one" value={box} />); });
  expect(put).toEqual([{ chat: 'one', text: 'words for one' }]);
  box = ''; // the box is empty already; this render still carries the words of the chat before
  await act(async () => { tree.update(<Box chat="two" value="words for one" />); });
  expect(put.filter((one) => one.chat === 'two')).toEqual([]);
  await act(async () => { tree.unmount(); });
});
