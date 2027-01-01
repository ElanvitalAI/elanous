import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withMadeNotice } from './made-notice.js';

const dir = mkdtempSync(join(tmpdir(), 'made-notice-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const FRAME = '<h1>eln app</h1><textarea></textarea><button>실행</button>';
const FULL = `<h1>빵집</h1>${'<p>매일 아침 굽는 빵을 소개합니다. 매일 아침 굽는 빵을 소개합니다.</p>'.repeat(4)}`;
type Turn = Parameters<ReturnType<typeof withMadeNotice>>[0];

async function chat(work: (turn: Turn, root: string) => Promise<void>, over: { userText?: string; aborted?: boolean } = {}) {
  const root = mkdtempSync(join(dir, 'turn-'));
  const said: string[] = [], kept: string[] = [], results: unknown[] = [];
  const turn: Turn = { sessionId: 's', cwd: root, userText: over.userText ?? '홈페이지 만들어 줘', isAborted: () => over.aborted ?? false,
    push: async (chunk) => { said.push(chunk); }, pushToolCall: async () => {}, pushToolResult: async (call) => { results.push(call.result); } };
  await withMadeNotice<Turn>((t) => work(t, root), { machineLocale: () => 'en-US', keep: (_id, text) => kept.push(text) })(turn);
  return { said: said.join(''), kept, results };
}
const appBuild = (text: (html: string) => string, html: string, answer: string) => async (turn: Turn, root: string) => {
  const workspace = join(root, 'eln-app');
  mkdirSync(join(workspace, 'frontend'), { recursive: true });
  writeFileSync(join(workspace, 'frontend', 'index.html'), html);
  await turn.pushToolCall({ id: '1', name: 'app_build', args: {} });
  await turn.pushToolResult({ id: '1', name: 'app_build', result: text(JSON.stringify({ kind: 'app-build', local: { workspace } })) });
  await turn.push(answer);
};

test('the model says «made» over an empty frame: the chat opens it, says what is there, and keeps that in the conversation', async () => {
  for (const shape of [(s: string) => s, (s: string) => JSON.parse(s) as string]) {
    const out = await chat(appBuild(shape, FRAME, '홈페이지를 만들고 실행해 두었습니다.'));
    expect(out.said).toContain('아직 틀만 있고 내용이 비어 있습니다');
    expect(out.said).toEndWith('내용을 채울까요?');
    expect(out.kept).toHaveLength(1);
    expect(out.results).toHaveLength(1);
  }
  expect((await chat(appBuild((s) => s, FRAME, 'I made it.'), { userText: 'Make me a home page' })).said).toContain('Shall I fill it in?');
});

test('nothing is added when it holds content, when the answer already says so, when the turn was stopped, or when nothing was made', async () => {
  expect((await chat(appBuild((s) => s, FULL, '만들었습니다.'))).said).toBe('만들었습니다.');
  expect((await chat(appBuild((s) => s, FRAME, '틀만 만들었습니다. 내용을 채울까요?'))).kept).toEqual([]);
  expect((await chat(appBuild((s) => s, FRAME, '만들었'), { aborted: true })).kept).toEqual([]);
  expect((await chat(async (turn) => { await turn.push('안녕하세요'); })).said).toBe('안녕하세요');
});

test('a page written by a file tool is read as it is when the turn ends, not as it was in between', async () => {
  const write = (last: string) => async (turn: Turn, root: string) => {
    for (const [id, html] of [['1', FRAME], ['2', last]] as const) {
      await turn.pushToolCall({ id, name: 'Write', args: { file_path: 'site/index.html' } });
      mkdirSync(join(root, 'site'), { recursive: true });
      writeFileSync(join(root, 'site', 'index.html'), html);
      await turn.pushToolResult({ id, name: 'Write', result: 'ok' });
    }
    await turn.push('다 만들었습니다.');
  };
  expect((await chat(write(FULL))).kept).toEqual([]);
  expect((await chat(write(''))).kept).toHaveLength(1);
});

test('a reported homepage that cannot be read is not silently accepted as made', async () => {
  const out = await chat(async (turn, root) => {
    await turn.pushToolCall({ id: '1', name: 'app_build', args: {} });
    await turn.pushToolResult({ id: '1', name: 'app_build', result: { local: { workspace: join(root, 'missing') } } });
    await turn.push('I made it.');
  }, { userText: 'Make me a homepage' });
  expect(out.said).toContain('I could not verify the page');
  expect(out.said).toContain('try again');
  expect(out.kept).toHaveLength(1);
});

test('an app build without a workspace cannot be silently accepted as made', async () => {
  const out = await chat(async (turn) => {
    await turn.pushToolCall({ id: '1', name: 'app_build', args: {} });
    await turn.pushToolResult({ id: '1', name: 'app_build', result: { error: 'build failed' } });
    await turn.push('I made it.');
  }, { userText: 'Make me a homepage' });
  expect(out.said).toContain('I could not verify the page');
  expect(out.kept).toHaveLength(1);
});

test('two pages made, one admitted: the other one is still named', async () => {
  const out = await chat(async (turn, root) => {
    for (const name of ['menu.html', 'map.html']) {
      await turn.pushToolCall({ id: name, name: 'Write', args: { file_path: name } });
      writeFileSync(join(root, name), FRAME);
      await turn.pushToolResult({ id: name, name: 'Write', result: 'ok' });
    }
    await turn.push('menu.html 은 틀만 만들었습니다. 지도도 다 만들었습니다.');
  });
  expect(out.kept).toHaveLength(1);
  expect(out.kept[0]).toContain('map.html');
  expect(out.kept[0]).not.toContain('menu.html');
});

test('an app whose names anybody can read is not finished: the chat says so, with no folder in the words', async () => {
  const server = "import http from 'node:http'; http.createServer(() => {}).listen(Number(process.env.PORT));";
  const work = (answer: string) => async (turn: Turn, root: string) => {
    await turn.pushToolCall({ id: '1', name: 'Write', args: { file_path: 'shop/server.js' } });
    mkdirSync(join(root, 'shop'), { recursive: true });
    writeFileSync(join(root, 'shop', 'server.js'), server);
    await turn.pushToolResult({ id: '1', name: 'Write', result: 'ok' });
    await turn.push(answer);
  };
  const asked: string[] = [];
  const say = async (state: 'open' | 'unknown' | 'locked' | 'none', repository = false) => {
    const root = mkdtempSync(join(dir, 'app-'));
    if (repository) mkdirSync(join(root, 'shop', '.git'), { recursive: true });
    const kept: string[] = [];
    const turn: Turn = { sessionId: 's', cwd: root, userText: '신청 앱 만들어 줘', isAborted: () => false, push: async () => {}, pushToolCall: async () => {}, pushToolResult: async () => {} };
    await withMadeNotice<Turn>((t) => work('완성했습니다.')(t, root), { keep: (_id, text) => kept.push(text),
      openList: async (folder) => { asked.push(folder.slice(root.length)); return state === 'open' ? { state, at: ['/admin'] } : state === 'unknown' ? { state, why: 'x' } : { state }; } })(turn);
    return kept.join('');
  };
  expect(await say('open')).toBe('아직 완성이 아닙니다. 사람들이 남긴 이름과 연락처를 누구나 볼 수 있습니다.\n고칠까요?');
  expect(await say('unknown')).toContain('확인하지 못했습니다');
  expect([await say('locked'), await say('none')]).toEqual(['', '']);
  expect(asked).toEqual(['/shop', '/shop', '/shop', '/shop']);
  // somebody's own repository is not copied and started
  expect(await say('open', true)).toBe('');
  expect(asked).toHaveLength(4);
});

test('a picture, model, script, or executable is not claimed when it is absent or cannot open', async () => {
  const out = await chat(async (turn, root) => {
    const write = async (name: string, contents: string | Buffer, mode?: number) => {
      const path = join(root, name);
      await turn.pushToolCall({ id: name, name: 'Write', args: { file_path: name } });
      writeFileSync(path, contents); if (mode) chmodSync(path, mode);
      await turn.pushToolResult({ id: name, name: 'Write', result: 'ok' });
    };
    await write('picture.png', 'not an image');
    await write('model.gltf', JSON.stringify({ broken: true }));
    await write('script.js', 'const = broken');
    await write('tool', '#!/bin/sh\\nprintf ok', 0o755);
    await write('missing.py', '');
    await turn.push('I made all five files.');
  }, { userText: 'Make an image, a model, a script, and an executable' });
  expect(out.said).toContain('I could not open these files');
  expect(out.said).toContain('picture.png');
  expect(out.said).toContain('model.gltf');
  expect(out.said).toContain('script.js');
  expect(out.said).toContain('missing.py');
  expect(out.kept).toHaveLength(1);
});
