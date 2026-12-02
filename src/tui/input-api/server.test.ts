// ELN-INPUT-API §2 «소켓» — a real unix socket: env → path, stale file replaced, 0700/0600, one JSON line in → one out,
// a live owner is never stolen, and the file is gone after close.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createContextRegistry } from '../../context.js';
import { elnInputSocketPath } from './server.js';
import { startElnInputApi } from './start.js';

let root = '';
const saved = { pane: process.env.ELANOUS_ELS_PANE, socket: process.env.ELANOUS_ELS_SOCKET };
// A short base: unix socket paths are length-limited on macOS.
beforeEach(() => { root = mkdtempSync(join('/tmp', 'eis-')); });
afterEach(() => {
  for (const [key, value] of [['ELANOUS_ELS_PANE', saved.pane], ['ELANOUS_ELS_SOCKET', saved.socket]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

function ask(path: string, line: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let out = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => { out += chunk; });
    socket.on('end', () => resolve(out));
    socket.on('error', reject);
    socket.write(line);
  });
}

function binding() {
  let editor = { text: 'hello from the test', cursor: 19 };
  return {
    tokens: new Map<string, string>(),
    registry: createContextRegistry(),
    nextOrdinal: (() => { let n = 0; return () => ++n; })(),
    editor: () => editor,
    setEditor: (next: { text: string; cursor: number }) => { editor = next; },
    refreshAttachments: async () => {},
    submit: () => true,
    setStatus: () => {},
    render: () => {},
    lastPersonKeyAt: () => 0,
    turnRunning: () => false,
    panelOpen: () => false,
  };
}

test('the socket path follows the els socket folder and the pane id', () => {
  expect(elnInputSocketPath({})).toBeNull();
  expect(elnInputSocketPath({ ELANOUS_ELS_PANE: 'p3' })).toBeNull();
  expect(elnInputSocketPath({ ELANOUS_ELS_PANE: '../p3', ELANOUS_ELS_SOCKET: '/x/els/els.sock' })).toBeNull();
  expect(elnInputSocketPath({ ELANOUS_ELS_PANE: 'p3', ELANOUS_ELS_SOCKET: '/x/els/els.sock' })).toBe('/x/els/eln-input/p3.sock');
});

test('a real unix socket: one JSON line in → one JSON line out, modes, busy owner kept, removed on close', async () => {
  process.env.ELANOUS_ELS_SOCKET = join(root, 'els', 'els.sock');
  process.env.ELANOUS_ELS_PANE = 'p9';
  const path = join(root, 'els', 'eln-input', 'p9.sock');
  // A crashed eln left a file behind: nobody answers on it, so it is replaced.
  mkdirSync(join(root, 'els', 'eln-input'), { recursive: true });
  writeFileSync(path, 'stale');

  const composer = binding();
  const door = await startElnInputApi(composer, process.env);
  expect(door).not.toBeNull();
  try {
    expect(statSync(path).isSocket()).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(root, 'els', 'eln-input')).mode & 0o777).toBe(0o700);

    expect(JSON.parse(await ask(path, '{"v":1,"id":"sock-1","op":"draft","action":"get"}\n')))
      .toEqual({ ok: true, id: 'sock-1', text: 'hello from the test' });

    const file = join(root, 'a.txt');
    writeFileSync(file, 'a\n');
    const answer = await ask(path, `${JSON.stringify({ v: 1, id: 'sock-2', op: 'attach', source: 'side-shell', paths: [file] })}\n`);
    expect(answer.endsWith('\n')).toBe(true);
    expect(JSON.parse(answer)).toEqual({ ok: true, id: 'sock-2', applied: true, attachmentIds: ['[attached 1: a.txt]'] });
    expect(composer.editor().text).toBe('hello from the test[attached 1: a.txt] ');

    expect(JSON.parse(await ask(path, 'garbage\n'))).toMatchObject({ ok: false, id: '', code: 'bad-request' });

    // A second eln in the same pane does not steal a live socket.
    expect(await startElnInputApi(binding(), process.env)).toBeNull();
    expect(JSON.parse(await ask(path, '{"v":1,"id":"sock-3","op":"state"}\n'))).toMatchObject({ ok: true, id: 'sock-3' });
  } finally {
    door?.close();
  }
  expect(existsSync(path)).toBe(false);
});
