// ELS-PER-CLIENT-FOCUS (대표 12-10 08:5x «현재 보고 있는 화면에서 키 입력이 없어지면 다른 창의 영향을 받는다 — 하단부도 그려지지
// 않을 때가 있다»). Live evidence (~/.elanous/els/pane-resize.jsonl, pane CLAUDE-OP): after every els server restart the two
// owner views (the person on mbpo over ssh · an unattended view on the mshq screen) re-attached in timer order and the LAST
// one took the PTY size — when that was the unattended view, the person's view letterboxed (rows missing at the bottom)
// until they typed. Scene: two owner views on one pane; the idle one re-attaches after the active one; read-only calls and
// automation (ls · read · send to another pane · a machine attach) run alongside — the active view keeps its size.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestEls } from './client.js';
import type { ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';

const envPaneAtStart = process.env[AUTH_PANE_TOKEN_ENV];
const envOwnerAtStart = process.env[AUTH_OWNER_TOKEN_ENV];
beforeEach(() => { delete process.env[AUTH_PANE_TOKEN_ENV]; delete process.env[AUTH_OWNER_TOKEN_ENV]; });
afterEach(() => {
  if (envPaneAtStart === undefined) delete process.env[AUTH_PANE_TOKEN_ENV]; else process.env[AUTH_PANE_TOKEN_ENV] = envPaneAtStart;
  if (envOwnerAtStart === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = envOwnerAtStart;
});

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const until = async (check: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!await check()) { if (Date.now() > stop) throw new Error('timed out waiting'); await new Promise((resolve) => setTimeout(resolve, 10)); }
};
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

interface Frame { readonly cols: number; readonly rows: number; readonly sizeOwner?: false }
/** One view, speaking the attach line itself so each view can carry its own person's idle time. */
function view(socketPath: string, pane: string, size: { cols: number; rows: number }, opts: { idleMs?: number; token?: string }) {
  const frames: Frame[] = [];
  const socket: Socket = createConnection(socketPath);
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    let at: number;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      try { const value = JSON.parse(line) as { type?: string } & Frame; if (value.type === 'frame' || value.type === 'frame-diff') frames.push(value); } catch { /* not a frame */ }
    }
  });
  const write = (value: object) => socket.write(`${JSON.stringify(value)}\n`);
  if (opts.token) write({ op: 'auth', token: opts.token, pid: process.pid });
  write({ op: 'attach', pane, cols: size.cols, rows: size.rows, ...(opts.idleMs !== undefined ? { idleMs: opts.idleMs } : {}) });
  return { frames, last: () => frames.at(-1), input: (bytes: string) => write({ op: 'input', bytes }), close: () => socket.destroy() };
}

test('SCENE 12-10: the idle view re-attaching last does not take the size; automation never moves the person view', async () => {
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-pcf-'));
  try {
    const sizes = new Map<string, { cols: number; rows: number }[]>();
    let n = 0;
    const spawn = (): ElsPty => {
      const id = `pty_${++n}`; sizes.set(id, []);
      return { id, isAlive: () => true, write: () => {}, renderScreen: async () => 'claude ›\n\n\n> input box\n── status ──', onExit: () => {}, kill: () => {},
        resize: (cols: number, rows: number) => { sizes.get(id)!.push({ cols, rows }); }, bracketedPaste: () => true } as unknown as ElsPty;
    };
    const started = await startElsServer({ stateRoot: root, spawn });
    if ('exitCode' in started) throw new Error(started.message);
    const owner = process.env[AUTH_OWNER_TOKEN_ENV]!;
    expect(owner).toBeTruthy();
    const socket = elsSocketPath(root);
    const newPane = async (ws: string) => (JSON.parse((await requestEls(socket, { op: 'new', ws, cwd: '/work', command: ['sh'] })).message) as { pane: string }).pane;
    const pane = await newPane('OP');
    const other = await newPane('HANDS');
    const person = { cols: 269, rows: 65 };       // the person's terminal (mbpo, typing two seconds ago)
    const idle = { cols: 152, rows: 46 };         // the unattended view (idle ten hours)

    // after a restart both re-attach; the unattended one comes back LAST
    const P = view(socket, pane, person, { idleMs: 2_000, token: owner });
    await until(() => P.frames.length > 0);
    const U = view(socket, pane, idle, { idleMs: 10 * 3600_000, token: owner });
    await until(() => U.frames.length > 0);
    await settle();
    expect(P.last()).toMatchObject(person);              // the person's view keeps its rows: the bottom is drawn
    expect(P.last()!.sizeOwner).toBeUndefined();
    expect(U.last()!.sizeOwner).toBe(false);             // the idle view letterboxes instead

    // WATCHED-TAB-WAITS: the server says when a person last used each open tab — the newest of both views, nothing for a closed one
    const people = async () => (JSON.parse((await requestEls(socket, { op: 'ls', people: true })).message) as { peopleAt: Record<string, number> }).peopleAt;
    expect(Object.keys(await people())).toEqual([pane]);
    expect(Date.now() - (await people())[pane]!).toBeLessThan(60_000);

    // read-only calls and automation on another pane: nothing moves the person's view
    const before = P.frames.length;
    expect((await requestEls(socket, { op: 'ls' })).exitCode).toBe(0);
    await requestEls(socket, { op: 'read', pane });
    await requestEls(socket, { op: 'send', pane: other, text: 'hello' });
    const machine = view(socket, pane, { cols: 80, rows: 24 }, {});   // a machine attach (no owner credential)
    await settle(300);
    machine.input('x');
    await settle(300);
    expect(P.last()).toMatchObject(person);
    expect(P.frames.slice(before).every((frame) => frame.cols === person.cols && frame.rows === person.rows)).toBe(true);

    // the person at the other screen types: that view takes the size (one PTY, one size) — and typing back returns it
    U.input('a');
    await until(() => P.last()?.rows === idle.rows);
    P.input('b');
    await until(() => P.last()?.rows === person.rows && P.last()?.sizeOwner === undefined);

    // the active view leaves: the view whose person was active last is promoted, not the machine one
    P.close();
    await until(() => U.last()?.rows === idle.rows && U.last()?.sizeOwner === undefined);
    U.close();
    await until(async () => (await people())[pane] === undefined);   // only the machine view is left: no person
    machine.close();
    await started.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
