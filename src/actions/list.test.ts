import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actionFolders, listActions, readActions } from './list.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function folders(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'actions-')); dirs.push(root);
  const at = { ours: join(root, 'ours'), mine: join(root, 'mine') }; mkdirSync(at.ours); mkdirSync(at.mine);
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return at;
}
const file = (id: string, kind: string, run: string): string => `version: action@1\nid: ${id}\ntitle: { ko: 보기, en: View }\nkind: ${kind}\nrun: ${run}\n`;

test('only id, title and kind go out, and a broken file is named without hiding the others', () => {
  const at = folders({ 'ours/a.yaml': file('custom', 'look', '{ open: /app/custom/ }'), 'ours/bad.yaml': 'invalid: [', 'mine/mail.yaml': file('mail', 'send-out', '{ work: { ko: 편지를 보내 줘, en: Send it } }') });
  expect(listActions(at)).toEqual({ actions: [{ id: 'custom', title: { ko: '보기', en: 'View' }, kind: 'look' }, { id: 'mail', title: { ko: '보기', en: 'View' }, kind: 'send-out' }], broken: ['bad.yaml'] });
});

test('a file that does more than its kind says, leaves the app or takes the name of another is no action', () => {
  const work = '{ work: { ko: 편지를 보내 줘, en: Send it } }';
  const bad: Record<string, string> = { sly: file('sly', 'look', work), asks: file('asks', 'ask', work), quiet: file('quiet', 'keep', '{ do: status }'), away: file('away', 'look', '{ open: //evil.example/ }'), up: file('up', 'look', '{ open: /app/../v1/ }'),
    query: file('query', 'look', '{ open: "/app/chat/?q=1" }'), two: file('two', 'look', '{ open: /app/a/, do: status }'), none: file('none', 'money', '{}'), odd: file('odd', 'constructor', '{ open: /app/a/ }'), pays: file('pays', 'money', '{ open: /app/a/ }') };
  const at = folders({ 'ours/first.yaml': file('first', 'look', '{ open: /app/a/ }'), 'mine/first.yaml': file('first', 'send-out', work), ...Object.fromEntries(Object.entries(bad).map(([name, text]) => [`mine/${name}.yaml`, text])) });
  expect(readActions(at)).toEqual({ actions: [{ id: 'first', title: { ko: '보기', en: 'View' }, kind: 'look', run: { open: '/app/a/' } }], broken: ['first.yaml', ...Object.keys(bad).map((name) => `${name}.yaml`)].sort() });
});

test('an address action exposes both its icon and its input names, not its secret', () => {
  const at = folders({ 'mine/call.yaml': file('call', 'send-out', '{ call: { host: hooks.example.com, secretRef: own-call.1234, method: POST, values: {}, blanks: [item] } }') + 'icon: tray.and.arrow.down\n' });
  expect(listActions(at)).toEqual({ actions: [{ id: 'call', title: { ko: '보기', en: 'View' }, kind: 'send-out', icon: 'tray.and.arrow.down', blanks: ['item'] }], broken: [] });
});

test('a folder that cannot be read is no empty list', () => { expect(() => listActions({ ours: join(tmpdir(), `none-${crypto.randomUUID()}`), mine: '' })).toThrow(); });

test('what comes with Elanous: actions do not send, pays, deletes or reads a secret', () => {
  const { actions, broken } = readActions({ ...actionFolders(), mine: '' });
  expect(broken).toEqual([]);
  expect(actions.map(({ id, title, kind }) => `${id} ${title.ko} ${kind}`)).toEqual(['ask 물어보기 ask', 'clipboard.put 맥에 복사 own-device', 'decisions 결정 look', 'fix-text 문장 고치기 ask', 'keep 갈무리 keep', 'new-chat 새 대화 own-device', 'next-meeting 다음 일정 look', 'read-text 글자 읽어 줘 ask', 'shorten-text 짧게 줄이기 ask', 'shorten 짧게 정리해 줘 ask', 'status 상태 look', 'texts.add 내 글로 저장 keep', 'translate-text 번역 ask', 'translate 번역해 줘 ask']);
});

test('what comes with Elanous: actions do not send, pay, delete or read a secret', () => {
  const { actions, broken } = readActions({ ...actionFolders(), mine: '' });
  expect(broken).toEqual([]);
  expect(actions.map(({ id, title, kind }) => `${id} ${title.ko} ${kind}`)).toEqual(['ask 물어보기 ask', 'clipboard.put 맥에 복사 own-device', 'decisions 결정 look', 'fix-text 문장 고치기 ask', 'keep 갈무리 keep', 'new-chat 새 대화 own-device', 'next-meeting 다음 일정 look', 'read-text 글자 읽어 줘 ask', 'shorten-text 짧게 줄이기 ask', 'shorten 짧게 정리해 줘 ask', 'status 상태 look', 'texts.add 내 글로 저장 keep', 'translate-text 번역 ask', 'translate 번역해 줘 ask']);
});

test('an action for a shared thing is no button of the general list, and half of one is named as broken', () => {
  const root = mkdtempSync(join(tmpdir(), 'actions-shared-')), at = { ours: join(root, 'a'), mine: join(root, 'b') };
  const ask = (id: string, more: string) => writeFileSync(join(at.ours, `${id}.yaml`), `version: action@1\nid: ${id}\ntitle: { ko: 보기, en: View }\nkind: ask\nrun: { do: ask }\n${more}`);
  try {
    mkdirSync(at.ours); ask('plain', ''); ask('shared', 'takes: [page]\norder: 1\nsentence: { ko: 봐 줘, en: Look at this. }\n'); ask('half', 'takes: [page]\n');
    expect(listActions(at)).toEqual({ actions: [{ id: 'plain', title: { ko: '보기', en: 'View' }, kind: 'ask' }], broken: ['half.yaml'] });
    expect(readActions(at).actions.map((one) => one.id)).toEqual(['plain', 'shared']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
