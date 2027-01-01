import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { MarkdownBody } from '../ChatMessage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function show(text: string, answer: () => Response) {
  const asked: string[] = [];
  const daemon = { client: { fetchResponse: async (path: string) => { asked.push(path); return answer(); } }, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'one', setSessionId: () => {}, setConfig: () => {} };
  let tree!: ReactTestRenderer;
  await act(async () => { tree = create(<DaemonContext.Provider value={daemon as never}><MarkdownBody text={text} /></DaemonContext.Provider>); });
  const link = () => tree.root.findAll((node) => node.type === 'button' && node.props['data-elanous-chat-file'] !== undefined);
  return { asked, tree, link, press: () => act(async () => { link()[0]!.props.onClick(); await new Promise((done) => setTimeout(done, 5)); }) };
}
const PLACE = '/tmp/elanous-attachments/att-a-bbbb/small.png';

test('a file the AI made opens over the window with «save», not at an address of the app', async () => {
  const chat = await show(`Made it. [Small picture](${PLACE})`, () => new Response('png', { headers: { 'content-type': 'image/png' } }));
  expect(chat.tree.root.findAllByType('a')).toHaveLength(0);
  await chat.press();
  expect(chat.asked).toEqual([`/v1/chat-files/raw?${new URLSearchParams({ session: 'one', path: PLACE })}`]);
  expect(chat.tree.root.findAll((node) => node.type === 'section' && node.props['data-elanous-made-file'] === 'small.png')).toHaveLength(1);
  expect(chat.tree.root.findAll((node) => node.type === 'button' && node.props['data-elanous-made-file-save'] !== undefined)).toHaveLength(1);
});
test('a file of another place is said in words with its place; one that is gone too', async () => {
  const other = await show('[Notes](/Users/a/notes.txt)', () => new Response('{}', { status: 403 }));
  await other.press();
  expect(JSON.stringify(other.tree.toJSON())).toContain('/Users/a/notes.txt');
  const gone = await show(`![small](${PLACE})`, () => new Response('{}', { status: 404 }));
  await gone.press();
  expect(JSON.stringify(gone.tree.toJSON())).toContain('no longer on the computer');
});
test('an ordinary link stays a link', async () => {
  const chat = await show('[site](https://example.com) [settings](/app/settings/)', () => new Response(''));
  expect([chat.link().length, chat.tree.root.findAllByType('a').length]).toEqual([0, 2]);
});
