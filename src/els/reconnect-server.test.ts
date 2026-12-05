// ELS-CLIENT-RECONNECT-ON-SERVER-RESTART — the full view (real attach client, real request client) against a REAL els
// server on a test state root, with the server dropped under it and brought back (what a rail does). The kill -9 of a
// real `els serve` with holder-kept panes is the pty receipt in the PR.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { attachEls, RECONNECT_NOTE } from './attach-client.js';
import { createAttachApp } from './attach-app.js';
import { requestEls } from './client.js';
import type { ElsPty } from './core.js';
import { elsSocketPath, startElsServer } from './server.js';
import { AUTH_OWNER_TOKEN_ENV, AUTH_PANE_TOKEN_ENV } from './server-auth.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanups: (() => Promise<void> | void)[] = [];
const ownerAtStart = process.env[AUTH_OWNER_TOKEN_ENV];
const paneAtStart = process.env[AUTH_PANE_TOKEN_ENV];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  if (ownerAtStart === undefined) delete process.env[AUTH_OWNER_TOKEN_ENV]; else process.env[AUTH_OWNER_TOKEN_ENV] = ownerAtStart;
  if (paneAtStart === undefined) delete process.env[AUTH_PANE_TOKEN_ENV]; else process.env[AUTH_PANE_TOKEN_ENV] = paneAtStart;
});
const until = async (check: () => boolean, ms = 5_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!check()) { if (Date.now() > stop) throw new Error('timed out waiting'); await new Promise((resolve) => setTimeout(resolve, 10)); }
};

/** A Unix-socket relay in front of the real server: `drop()` destroys every relayed connection at once and unbinds (what a
 *  killed server looks like to a client: the stream dies, the socket file is gone, a reconnect gets ENOENT/ECONNREFUSED),
 *  `up()` binds again (the restarted server). The real server and its panes live on behind it — as panes live on in
 *  their holders across a real restart. */
function relay(front: string, back: string) {
  const live = new Set<net.Socket>();
  let server: net.Server | undefined;
  const up = async (): Promise<void> => {
    server = net.createServer((client) => {
      const upstream = net.createConnection(back);
      live.add(client); live.add(upstream);
      client.pipe(upstream); upstream.pipe(client);
      const done = (): void => { client.destroy(); upstream.destroy(); live.delete(client); live.delete(upstream); };
      client.on('error', done); upstream.on('error', done); client.on('close', done); upstream.on('close', done);
    });
    await new Promise<void>((resolve) => server!.listen(front, resolve));
  };
  const drop = async (): Promise<void> => {
    const closing = server; server = undefined;
    for (const socket of live) socket.destroy();
    live.clear();
    if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()));
    try { rmSync(front, { force: true }); } catch { /* already gone */ }
  };
  return { up, drop };
}

test('server dropped under an attached view (stream dies, socket gone) → the view waits, re-attaches the SAME tab, the typed-but-unsent keys reach it once', async () => {
  delete process.env[AUTH_PANE_TOKEN_ENV];
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-rc-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const writes: { pty: string; text: string }[] = [];
  const pty = (id: string): ElsPty => ({ id, isAlive: () => true, write: (text) => { writes.push({ pty: id, text }); }, renderScreen: async () => `screen of ${id}\n`, onExit: () => {}, kill: () => {}, resize: () => {} });
  let n = 0;
  const started = await startElsServer({ stateRoot: root, spawn: () => pty(`pty_${++n}`), stall: false, mailWake: false });
  if ('exitCode' in started) throw new Error(started.message);
  cleanups.push(() => started.close());
  const back = elsSocketPath(root);
  const first = JSON.parse((await requestEls(back, { op: 'new', ws: 'A', cwd: '/tmp', command: ['sh'] })).message).pane as string;
  const second = JSON.parse((await requestEls(back, { op: 'new', ws: 'A', cwd: '/tmp', command: ['sh'] })).message).pane as string;
  expect(first).not.toBe(second);
  // the view talks to the relay; the owner-token file the attach re-reads sits next to the socket it dials
  const frontDir = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-rf-'));
  cleanups.push(() => rmSync(frontDir, { recursive: true, force: true }));
  writeFileSync(join(frontDir, 'owner-token'), readFileSync(join(dirname(back), 'owner-token'), 'utf8'));
  const front = join(frontDir, 'els.sock');
  const wire = relay(front, back);
  await wire.up();
  cleanups.push(() => wire.drop());
  let poll: () => void = () => {};
  const screens: string[] = [];
  const app = createAttachApp({
    request: (request) => requestEls(front, request),
    attach: (pane, size, handlers) => attachEls(front, pane, size, handlers),
    write: (text) => { screens.push(text); }, size: () => ({ cols: 100, rows: 20 }), cwd: '/tmp', env: {},
    setInterval: (callback) => { poll = callback; return 0; }, clearInterval: () => {}, pollMs: 1_000, chatCommand: [],
    memory: { load: () => ({}), save: () => {} },
    reconnect: { backoffInitialMs: 1, backoffFactor: 1, backoffMaxMs: 1, giveUpAfterMs: 60_000, inputHoldMaxBytes: 4_096 },
  });
  cleanups.push(() => { app.key('\u0002q'); });
  await app.start(second);
  await until(() => screens.some((s) => s.includes('screen of pty_2')));
  // the rail: the server goes away under the attached view
  await wire.drop();
  await until(() => screens.at(-1)!.includes(RECONNECT_NOTE));
  app.key('echo held\r');                                          // typed while no server answers
  poll(); await new Promise((resolve) => setTimeout(resolve, 30)); // a poll while it is down: ENOENT — still waiting, nothing ends
  expect(await Promise.race([app.done.then(() => 'ended'), new Promise((resolve) => setTimeout(() => resolve('still running'), 20))])).toBe('still running');
  expect(writes.filter((w) => w.text.includes('echo held'))).toEqual([]);
  // the server is back: the next poll re-attaches the same tab and the held keys reach ITS pane, once
  await wire.up();
  poll();
  await until(() => writes.some((w) => w.text.includes('echo held')));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(writes.filter((w) => w.text.includes('echo held'))).toEqual([{ pty: 'pty_2', text: 'echo held\r' }]);
  await until(() => !screens.at(-1)!.includes(RECONNECT_NOTE));
  expect(screens.at(-1)).toContain('screen of pty_2');
}, 30_000);
