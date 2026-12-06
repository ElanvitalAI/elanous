// ELS-DRAG-COPY (대표 12-06 10:3x «els 마우스 드래그 시 클립보드 복사가 동작 안 함»): a pane program that takes the mouse copies
// its own drag selection with an OSC 52 write; the pane's emulator used to drop it. End to end through a throwaway els
// server: the write in the pane output (split across two chunks) reaches the attached view's onClipboard once.
import { afterAll, afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachEls } from './attach-client.js';
import { requestEls } from './client.js';
import type { ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';

// The throwaway server does not know the inherited pane credential (attach-frame-diff.test.ts pattern · restored after).
const scrubbedElsEnv: Array<[string, string]> = [];
for (const name of Object.keys(process.env)) {
  if (!name.startsWith('ELANOUS_ELS_')) continue;
  const value = process.env[name];
  if (value !== undefined) scrubbedElsEnv.push([name, value]);
  delete process.env[name];
}
afterAll(() => { for (const [name, value] of scrubbedElsEnv) process.env[name] = value; });

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const until = async (check: () => boolean, ms = 4_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!check()) { if (Date.now() > stop) throw new Error('timed out waiting'); await new Promise((resolve) => setTimeout(resolve, 10)); }
};

test('a pane program\'s OSC 52 write (split across output chunks) reaches the attached view as one clipboard text', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-clip-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const listeners = new Set<(data: string) => void>();
  let subscribed = false;                                     // the attach subscribed to the pane output
  const pty: ElsPty = { id: 'pty_1', isAlive: () => true, write: () => {}, renderScreen: async () => 'ready\n',
    onExit: () => {}, kill: () => {}, resize: () => {},
    onOutput: (cb) => { listeners.add(cb); subscribed = true; return { dispose: () => { listeners.delete(cb); } }; } };
  const started = await startElsServer({ stateRoot: root, spawn: () => pty });
  if ('exitCode' in started) throw new Error(started.message);
  cleanups.push(() => started.close());
  const created = await requestEls(elsSocketPath(root), { op: 'new', ws: 'OP', cwd: '/work', command: ['sh'] });
  const pane = (JSON.parse(created.message) as { pane: string }).pane;
  const copied: string[] = [];
  let framed = false;
  const attached = attachEls(elsSocketPath(root), pane, { cols: 80, rows: 24 }, {
    onFrame: () => { framed = true; }, onEnd: () => {}, onClipboard: (text) => { copied.push(text); },
  });
  cleanups.push(() => attached.detach());
  await until(() => framed && subscribed);
  const write = `\u001b]52;c;${Buffer.from('드래그 copy', 'utf8').toString('base64')}\u0007`;
  for (const cb of listeners) cb(`out ${write.slice(0, 9)}`);
  for (const cb of listeners) cb(`${write.slice(9)} tail`);
  await until(() => copied.length === 1);
  expect(copied).toEqual(['드래그 copy']);
});
