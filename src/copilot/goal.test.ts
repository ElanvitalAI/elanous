import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withMadeNotice } from '../acp/made-notice.js';

type Turn = Parameters<ReturnType<typeof withMadeNotice>>[0];
const root = mkdtempSync(join(tmpdir(), 'copilot-goal-made-check-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function chat(work: (turn: Turn, cwd: string) => Promise<void>, userText: string) {
  const cwd = mkdtempSync(join(root, 'class-pc-'));
  const said: string[] = [];
  const kept: string[] = [];
  const turn: Turn = {
    sessionId: 'class-pc-once',
    cwd,
    userText,
    isAborted: () => false,
    push: async (chunk) => { said.push(chunk); },
    pushToolCall: async () => {},
    pushToolResult: async () => {},
  };
  await withMadeNotice<Turn>((current) => work(current, cwd), {
    machineLocale: () => 'en-US',
    keep: (_id, text) => kept.push(text),
  })(turn);
  return { said: said.join(''), kept };
}

async function write(turn: Turn, cwd: string, name: string, contents: string | Buffer) {
  const path = join(cwd, name);
  await turn.pushToolCall({ id: name, name: 'Write', args: { file_path: name } });
  writeFileSync(path, contents);
  await turn.pushToolResult({ id: name, name: 'Write', result: 'ok' });
}

test('C1: a picture, model, or script is claimed only when it exists and opens', async () => {
  const out = await chat(async (turn, cwd) => {
    await write(turn, cwd, 'picture.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    await write(turn, cwd, 'model.gltf', JSON.stringify({ asset: { version: '2.0' }, meshes: [] }));
    await write(turn, cwd, 'script.js', 'const answer = 42;');
    await turn.push('I made the picture, model, and script.');
  }, 'Make a picture, a model, and a script.');

  expect(out.said).toBe('I made the picture, model, and script.');
  expect(out.kept).toEqual([]);
});

test('E1: an existing empty file is not reported as made', async () => {
  const out = await chat(async (turn, cwd) => {
    await write(turn, cwd, 'empty.png', Buffer.alloc(0));
    await turn.push('I made the picture.');
  }, 'Make a picture.');

  expect(out.said).toContain('I could not open these files');
  expect(out.said).toContain('empty.png');
  expect(out.kept).toHaveLength(1);
});

test('U1: a class-PC person creates the artifacts in one chat turn', async () => {
  let turns = 0;
  const out = await chat(async (turn, cwd) => {
    turns += 1;
    await write(turn, cwd, 'class-picture.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
    await write(turn, cwd, 'class-model.gltf', JSON.stringify({ asset: { version: '2.0' }, nodes: [] }));
    await write(turn, cwd, 'class-script.js', 'console.log("ready");');
    await turn.push('I made the picture, model, and script on this class PC.');
  }, 'On this class PC, make a picture, a model, and a script once.');

  expect(turns).toBe(1);
  expect(out.said).toBe('I made the picture, model, and script on this class PC.');
  expect(out.kept).toEqual([]);
});
