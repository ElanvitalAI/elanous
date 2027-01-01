import { expect, test } from 'bun:test';
import { fingerNeeded, withoutFinger, toolNeedsFinger } from './needs-finger.js';

test('money, secrets, sending and deletion need the finger; what a harmless tool reads or writes says nothing', () => {
  const yes: [string, Record<string, unknown>?][] = [['Bash', { command: 'rm -rf old' }], ['Bash', { command: ['git', 'rm', 'x'] }], ['gmail_send_message'], ['mcp__shop__purchase_item'], ['delete_file', { path: 'a' }],
    ['desktop_browser_click', { browserConfirmation: { button: '결제하기', fields: [] } }], ['desktop_browser_click', { browserConfirmation: { button: 'Generate', fields: [], credit: { previouslyPressed: false } } }],
    ['desktop_browser_type', { browserConfirmation: { button: 'Next', fields: [{ name: 'p', value: '', password: true }] } }], ['x', { browserConfirmation: { kind: 'saved-sign-in', button: 'ok' } }]];
  for (const [name, args] of yes) expect([name, toolNeedsFinger(name, args)]).toEqual([name, true]);
  const no: [string, Record<string, unknown>?][] = [['Bash', { command: 'ls src/messages' }], ['Bash', { command: 'git commit -m "message"' }], ['Edit', { file_path: 'a.md', new_string: '돈을 보내고 모두 지워' }], ['desktop_browser_click', { browserConfirmation: { button: 'Next page', fields: [{ name: 'q', value: 'x', password: false }] } }]];
  for (const [name, args] of no) expect([name, args, toolNeedsFinger(name, args)]).toEqual([name, args, false]);
});

test('an answer of a phone where nobody was asked for the finger is told from one where somebody was, and from a computer', () => {
  const from = (agent: string, body?: unknown) => withoutFinger(new Request('http://x/', { headers: { 'user-agent': agent } }), body);
  expect(from('Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)')).toBe(true); expect(from('Mozilla/5.0 (Linux; Android 16) Mobile')).toBe(true);
  expect(from('Mozilla/5.0 (Macintosh; Intel Mac OS X)', { on: 'phone' })).toBe(true); expect(from('Mozilla/5.0 (Macintosh; Intel Mac OS X)', { decision: 'approved' })).toBe(false);
  for (const app of ['Elanous/4 CFNetwork/3860 Darwin/27.2.0', 'okhttp/4.12.0']) {
    expect(from(app, { decision: 'approved' })).toBe(true); // up to build 4 no word of it: three of its screens did not ask
    expect([from(app, { owner: 'yes' }), from(app, { owner: 'checked' })]).toEqual([true, false]);
  }
  expect(from('Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)', { owner: 'checked' })).toBe(true); // a page cannot ask, whatever it says
  expect(from('')).toBe(false); expect(from('curl/8.7.1')).toBe(false);
});

test('an app is told in a sentence it can show, never as a lost connection; a page gets the name of the refusal', async () => {
  const to = async (agent: string) => { const said = fingerNeeded(new Request('http://x/', { headers: { 'user-agent': agent } })); return [said.status, await said.json() as { error: string; code?: string }] as const; };
  const [status, said] = await to('Elanous/4 CFNetwork/3860 Darwin/27.2.0');
  expect([401, 403, 404, 409]).not.toContain(status); expect(said.code).toBe('finger-needed'); expect(said.error).toContain('컴퓨터에서 답해 주세요');
  expect(await to('Mozilla/5.0 (iPhone)')).toMatchObject([403, { error: 'finger-needed' }]);
});
