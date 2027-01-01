/** The app's real key sender against the real ACP server; only the shell behind it is a stand-in (the last test uses a real one). */
import { afterEach, expect, test } from 'bun:test';
import * as acp from '@agentclientprotocol/sdk';
import { connect as dial, createServer, type AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cellFoldersFile, takeCellFolder, writeCellFolders } from '../desktop-overview/cells-after-update.js';
import { DaemonClient } from '../../apps/pwa/src/lib/daemon-client';
import { createTerminalInputSender } from '../../apps/pwa/src/components/terminal/terminal-input-sender';
import { createWsBridge } from '../boot/ws-bridge.js';
import type { PreviewTerminal } from '../preview/terminal.js';
import { createInProcessAcpBridge } from '../tui-client/acp-transport-local.js';
import { __resetPreviewTapRegistry, findPreviewTerminalsById, registerPreviewTerminalForWebTap } from '../web-terminal/preview-tap-registry.js';
import { parseElanousTermEnvelope } from './elanous-extensions.js';
import { runAcpServer } from './server.js';
import type { AcpConnectionHandler } from './transport/index.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); __resetPreviewTapRegistry(); });

async function daemon(shell?: PreviewTerminal) {
  const stop = new AbortController();
  let accept!: AcpConnectionHandler;
  const accepting = new Promise<void>((resolve) => {
    const server = runAcpServer({
      shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'],
      ...(shell ? { createWebTerminal: () => shell } : {}),
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'keys://', close: async () => {} }; },
    });
    closers.push(async () => { stop.abort(); await server; });
  });
  await accepting;
  let peers = 0;
  return async (terminalId: string, onOutput: (data: string) => void = () => {}, onEnd: (code: number) => void = () => {}) => {
    const bridge = createInProcessAcpBridge();
    const gone = Promise.resolve(accept({ ...bridge.a, peerId: `peer-${++peers}`, close: () => bridge.a.writable.close() }));
    const client = acp.client({ name: 'app' })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        const u = params.update as { sessionUpdate: string; content?: { text?: string } };
        const env = u.sessionUpdate === 'agent_thought_chunk' ? parseElanousTermEnvelope(u.content?.text ?? '') : null;
        if (env?.method === 'terminalOutput') onOutput(env.payload.data);
        if (env?.method === 'terminalExit') onEnd(env.payload.code);
      })
      .connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    let open = true;
    const close = async () => { if (!open) return; open = false; client.close(); await bridge.b.writable.close(); await gone; };
    closers.push(close);
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: tmpdir(), mcpServers: [] });
    await client.agent.request('terminal/spawn', { sessionId, terminalId, cwd: tmpdir(), shell: '/bin/sh' });
    const lost: number[] = [];
    const sender = createTerminalInputSender({
      send: (method, params) => client.agent.request(method, params), ready: Promise.resolve(sessionId), getSessionId: () => sessionId,
      terminalId, getPeerId: () => 'app', log: (_event, { dropped }) => { lost.push(dropped); },
    });
    await wait(0);
    const ask = (method: string, params: Record<string, unknown>) => client.agent.request(method, { sessionId, terminalId, ...params }) as Promise<Record<string, unknown>>;
    const destroy = () => client.agent.request('terminal/destroy', { sessionId, terminalId });
    return { sessionId, type: (text: string) => { for (const key of text) sender.push(key); }, close, lost, destroy, ask };
  };
}

function standInShell() {
  let typed = '';
  const shell = { isAlive: true, pid: 1, cols: 80, rows: 24, start() {}, stop() {}, render: () => '', renderNow: async () => '', resize() {}, addRawOutputTap: () => () => {}, write: (data: string) => { typed += data; } };
  return { shell: shell as unknown as PreviewTerminal, typed: () => typed };
}
const text = (name: string, n: number) => Array.from({ length: n }, (_, i) => `${name}${i};`).join('');

test('resize flushes queued output for every attached session before changing size', async () => {
  const taps = new Set<(data: string) => void>();
  const order: string[] = [];
  let failResize = false;
  const shell = { ...standInShell().shell,
    addRawOutputTap(cb: (data: string) => void) { taps.add(cb); return () => taps.delete(cb); },
    resize() { order.push('resize'); if (failResize) throw new Error('resize failed'); },
  } as unknown as PreviewTerminal;
  const connect = await daemon(shell);
  const first = await connect('t');
  const second = await connect('t');
  for (const [session, label] of [[first.sessionId, 'one'], [second.sessionId, 'two']] as const) {
    registerPreviewTerminalForWebTap(shell, session, 't', {
      async terminalOutput(_session, _terminal, data) { order.push(`${label}:${data}`); return true; },
    });
  }
  const emit = (data: string) => { for (const tap of [...taps]) tap(data); };
  emit('first'); emit('queued');
  expect(await first.ask('terminal/resize', { cols: 100, rows: 30 })).toEqual({ delivered: true, cols: 100, rows: 30 });
  expect(order).toEqual(['one:first', 'two:first', 'one:queued', 'two:queued', 'resize']);
  expect(await first.ask('terminal/resize', { terminalId: 'missing', cols: 100, rows: 30 })).toEqual({ delivered: false, reason: 'unknown_terminal' });
  failResize = true;
  expect(await first.ask('terminal/resize', { cols: 100, rows: 30 })).toEqual({ delivered: false, reason: 'Error: resize failed' });
});

test('a thousand keys typed without waiting arrive once each and in order', async () => {
  const s = standInShell(); const app = await (await daemon(s.shell))('t1');
  const all = text('k', 200); app.type(all);
  for (let i = 0; i < 100 && s.typed().length < all.length; i++) await wait(20);
  await wait(50);
  expect(s.typed()).toBe(all);
  expect(app.lost).toEqual([]);
});

test('the line breaks with keys on their way: what arrived is an unbroken beginning, the rest is reported, and nothing is sent again after reconnecting', async () => {
  const s = standInShell(); const connect = await daemon(s.shell);
  for (const pause of [0, 1, 3]) {
    const before = s.typed().length; const app = await connect('t1'); const all = text('a', 300);
    app.type(all); if (pause) await wait(pause); await app.close(); await wait(50);
    const arrived = s.typed().slice(before);
    expect(all.startsWith(arrived)).toBe(true);
    // A key may arrive while its answer is lost: it is then reported although it came. It is never the other way round.
    expect((app.lost[0] ?? 0) >= all.length - arrived.length).toBe(true);
    expect(app.lost.length <= 1).toBe(true);
    const again = await connect('t1'); again.type('back'); await wait(100);
    expect(s.typed().slice(before)).toBe(`${arrived}back`); await again.close();
  }
});

test.skipIf(process.platform === 'win32')('a shell that prints and ends at once still shows its last line', async () => {
  const connect = await daemon();
  for (let i = 0; i < 10; i++) {
    let seen = ''; const app = await connect(`last-${i}`, (data) => { seen += data; });
    await wait(150); app.type("printf 'LAST%s' -LINE; exit\r");
    for (let k = 0; k < 100 && !seen.includes('LAST-LINE'); k++) await wait(20);
    expect(seen).toContain('LAST-LINE');
    await app.close();
  }
}, 60_000);

test.skipIf(process.platform === 'win32')('a shell that ends by itself is told once, with its code, after its last output; closing the terminal says nothing', async () => {
  const connect = await daemon();
  for (let i = 0; i < 10; i++) {
    const seen: string[] = []; const left: number[] = []; const app = await connect(`end-${i}`, (data) => { seen.push(data); }, (code) => { seen.push(`<end ${code}>`); left.push(findPreviewTerminalsById(`end-${i}`).filter(({ pt }) => pt.isAlive).length); });
    await wait(150); app.type("printf 'LAST%s' -LINE; exit 3\r");
    for (let k = 0; k < 150 && !seen.some((s) => s.startsWith('<end')); k++) await wait(20);
    await wait(100); const all = seen.join(''); expect(all.match(/<end [^>]*>/g)).toEqual(['<end 3>']); expect(all.endsWith('<end 3>')).toBe(true); expect(all).toContain('LAST-LINE');
    expect(left).toEqual([0]); // a list that asks on hearing of the end is not told «alive»
    await app.close();
  }
  const ends: number[] = []; const app = await connect('closed', () => {}, (code) => { ends.push(code); });
  await wait(150); await app.destroy(); await wait(500); expect(ends).toEqual([]);
}, 60_000);

test('the page\'s own connection over a slow socket: keys leave without waiting for answers and arrive in order', async () => {
  const s = standInShell(); const stop = new AbortController(); let accept!: AcpConnectionHandler;
  await new Promise<void>((resolve) => {
    const server = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'], createWebTerminal: () => s.shell,
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'keys-ws://', close: async () => {} }; } });
    closers.push(async () => { stop.abort(); await server; });
  });
  const bridge = createWsBridge({ acpOnConnection: accept, hostname: '127.0.0.1', port: 0, trace: () => {} });
  const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => bridge.tryUpgrade(req, srv as never) ?? new Response(''), websocket: bridge.websocket as never });
  const oneWay = 50; const later = (from: NodeJS.ReadableStream, to: NodeJS.WritableStream) => from.on('data', (d) => { setTimeout(() => to.write(d), oneWay); });
  const line = createServer((down) => { const up = dial(http.port!, '127.0.0.1'); later(up, down); later(down, up); for (const end of [up, down]) end.on('error', () => {}); down.on('close', () => up.destroy()); });
  await new Promise<void>((r) => { line.listen(0, '127.0.0.1', r); });
  closers.push(async () => { line.close(); await http.stop(true); });
  const { port } = line.address() as AddressInfo;
  const page = new DaemonClient({ baseUrl: `http://127.0.0.1:${port}`, token: '', provider: 'test' } as never).connectAcp({});
  const sessionId = await page.ready; await page.send('terminal/spawn', { sessionId, terminalId: 'slow', cwd: tmpdir(), shell: '/bin/sh' });
  const lost: number[] = []; const sender = createTerminalInputSender({ send: (method, params) => page.send(method, params), ready: page.ready, getSessionId: () => sessionId,
    terminalId: 'slow', getPeerId: () => 'app', log: (_event, { dropped }) => { lost.push(dropped); } });
  await wait(0); const all = text('s', 40); const t = Date.now(); for (const key of all) sender.push(key);
  while (s.typed().length < all.length && Date.now() - t < 10_000) await wait(5); // 출처: a bound for a broken run only; a good one is done within 1.5 s
  const took = Date.now() - t; expect(s.typed()).toBe(all); expect(took < 1500).toBe(true); // 출처: #53572 — 150 keys, each waiting for its answer over 2 x 50 ms, take 15 s
  await wait(150); expect(lost).toEqual([]); sender.dispose(); page.close();
});

test('after an update the shell of the same cell starts in the folder it was in, and says so once', async () => {
  const config = mkdtempSync(join(tmpdir(), 'cells-after-update-')), folder = join(config, 'work');
  mkdirSync(folder);
  writeCellFolders({ 'split-kept': folder }, cellFoldersFile(config));
  const before = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = config;
  try {
    expect(takeCellFolder('split-other')).toBeNull();
    const started: string[] = [];
    const stop = new AbortController();
    let accept!: AcpConnectionHandler;
    const ready = new Promise<void>((resolve) => {
      const server = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'],
        createWebTerminal: (opts) => { started.push(opts.cwd); return standInShell().shell; },
        transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'cells://', close: async () => {} }; } });
      closers.push(async () => { stop.abort(); await server; });
    });
    await ready;
    const bridge = createInProcessAcpBridge();
    const gone = Promise.resolve(accept({ ...bridge.a, peerId: 'cells', close: () => bridge.a.writable.close() }));
    const client = acp.client({ name: 'app' }).connect(acp.ndJsonStream(bridge.b.writable, bridge.b.readable));
    closers.push(async () => { client.close(); await bridge.b.writable.close(); await gone; });
    await client.agent.request(acp.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await client.agent.request(acp.methods.agent.session.new, { cwd: tmpdir(), mcpServers: [] });
    const open = (terminalId: string) => client.agent.request('terminal/spawn', { sessionId, terminalId, cwd: tmpdir() });
    expect(await open('split-kept')).toMatchObject({ status: 'spawned', afterUpdate: true });
    expect((await open('split-new') as { afterUpdate?: boolean }).afterUpdate).toBeUndefined();
    expect(started).toEqual([folder, tmpdir()]);
  } finally { if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before; }
});

test('letters of a phone that lost its line come once: the shell says how far they came, and a late copy is not written', async () => {
  const { shell, typed } = standInShell();
  const connect = await daemon(shell);
  const before = await connect('t');
  await before.ask('terminal/input', { data: 'ab', writer: 'phone', n: 2 });
  await before.ask('terminal/input', { data: 'c', writer: 'phone', n: 3 });
  const after = await connect('t');
  const answer = await after.ask('terminal/spawn', { readUpTo: null, writer: 'phone' });
  expect(answer).toMatchObject({ status: 'attached', typed: 3 });
  // The answer to 3 was lost, so the phone sends what came after it; the old line hands its copy over late.
  await after.ask('terminal/input', { data: 'd', writer: 'phone', n: 4 });
  expect(await before.ask('terminal/input', { data: 'd', writer: 'phone', n: 4 })).toEqual({ delivered: true, bytes: 0 });
  await after.ask('terminal/input', { data: 'e', writer: 'other', n: 1 });
  await after.ask('terminal/input', { data: 'f' });
  expect(typed()).toBe('abcdef');
});
