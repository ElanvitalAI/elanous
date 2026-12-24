import { afterEach, expect, test } from 'bun:test';
import { Terminal } from '@xterm/headless';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { parseElanousTermEnvelope } from '../acp/elanous-extensions.js';
import { runAcpServer, type AcpServerHandle } from '../acp/server.js';
import type { AcpConnectionHandler } from '../acp/transport/index.js';
import { createWsBridge } from '../boot/ws-bridge.js';
import { PreviewTerminal } from '../preview/terminal.js';
import { OutputBacklog } from './output-backlog.js';
import { __resetPreviewTapRegistry } from './preview-tap-registry.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean) => { for (let i = 0; i < 1000 && !ok(); i++) await wait(20); expect(ok()).toBe(true); };
const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); __resetPreviewTapRegistry(); });

function slowViewer() {
  const sent: string[] = []; let go = () => {};
  const backlog = new OutputBacklog((data) => { sent.push(data); return new Promise<void>((r) => { go = r; }); }, async () => async () => 'PAINTED');
  return { backlog, sent, next: async () => { go(); await wait(0); } };
}

test('the first piece goes at once; while it is on its way the rest waits and then travels as one, nothing missing', async () => {
  const v = slowViewer(); for (const piece of ['a', 'b', 'c']) void v.backlog.push(piece);
  expect(v.sent).toEqual(['a']); await v.next(); expect(v.sent).toEqual(['a', 'bc']);
  void v.backlog.push('d'); await v.next(); await v.next(); void v.backlog.push('e'); expect(v.sent).toEqual(['a', 'bc', 'd', 'e']);
});

test('over the bound: the newest output from the start of a line, the modes set in the lost part, then the screen once', async () => {
  const v = slowViewer(); void v.backlog.push('first'); void v.backlog.push('\x1b[?1049h\x1b[?2004h\x1b[2;9r\x1b[?2004l');
  const line = `${'x'.repeat(99)}\n`; const block = line.repeat(1000);
  for (let i = 0; i < 100; i++) void v.backlog.push(block);
  void v.backlog.push('last'); await v.next();
  const got = v.sent[1]!; const head = '\x1b[0m\x1b[?1049h\x1b[2;9r\x1b[?2004l';
  expect(got.startsWith(`${head}xxx`)).toBe(true); expect(got.endsWith('\nlastPAINTED')).toBe(true);
  const kept = got.length - head.length - 'lastPAINTED'.length;
  expect(kept % line.length).toBe(0);
  expect(kept > 2_000_000 && kept < 4_200_000).toBe(true); // 출처: terminal-output.yaml keep_kb 2048, kept up to twice
  await v.next(); void v.backlog.push('more'); expect(v.sent[2]).toBe('more');
});

const overBound = async (...parts: string[]) => { const v = slowViewer(); void v.backlog.push('first'); for (const part of parts) void v.backlog.push(part); await v.next(); return v.sent[1]!; };

test('output without a line end keeps its newest part, and never begins inside a control sequence or a character', async () => {
  const long = Array.from({ length: 700_000 }, (_, i) => String(i % 10_000_000).padStart(7, '0')).join(''); // 출처: 4.9 MB, more than twice keep_kb 2048
  const got = await overBound(long); expect(got.startsWith('\x1b[0m') && got.endsWith('PAINTED')).toBe(true);
  const kept = got.slice(4, -'PAINTED'.length); expect(kept.length).toBe(2_097_152); expect(long.endsWith(kept)).toBe(true); // 출처: keep_kb 2048
  for (const odd of [0, 1]) expect((await overBound(`${'z'.repeat(odd)}${'😀'.repeat(2_200_000)}`)).slice(4, 6)).toBe('😀');
  const picture = await overBound(`\x1b]1337;File=:${'Q'.repeat(3_000_000)}\x07${'x'.repeat(1_400_000)}`); expect(picture).toBe(`\x1b[0m${'x'.repeat(1_400_000)}PAINTED`);
});

test('modes set together and ended one by one end as the shell has them', async () => {
  const got = await overBound('\x1b[?1000;1006h\x1b[?1000l\x1b[?2004h', `${'y'.repeat(99)}\n`.repeat(50_000));
  expect(got.startsWith('\x1b[0m\x1b[?1006h\x1b[?1000l\x1b[?2004hy')).toBe(true);
});

test('a viewer whose connection breaks does not stop the next output, and a screen that never comes does not hold it', async () => {
  const sent: string[] = [];
  const b = new OutputBacklog(async (data) => { sent.push(data); throw new Error('gone'); }, async () => () => new Promise<string>(() => {}));
  await b.push('a'); await b.push('b'); expect(sent).toEqual(['a', 'b']);
  await b.push('y\n'.repeat(3_000_000)); expect(sent[2]!.endsWith('y\n')).toBe(true); // 출처: more than twice keep_kb 2048
});

/** What answer `i` says: its own number all the way, between two marks. */
const body = (i: number, size: number) => `<${`${i} `.repeat(Math.ceil(size / (String(i).length + 1))).slice(0, Math.max(0, size - 2))}>`;

/** Pages over real sockets. Pausing `up()` stops a page's network from taking anything, as when a laptop sleeps. */
async function daemon() {
  const stop = new AbortController(); let accept!: AcpConnectionHandler; const shells: PreviewTerminal[] = []; let handle!: AcpServerHandle; let closed = 0;
  await new Promise<void>((resolve) => {
    const server = runAcpServer({
      shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'], onHandle: (h) => { handle = h; },
      createWebTerminal: (o) => { const t = new PreviewTerminal(o); shells.push(t); return t; },
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'behind://', close: async () => {} }; },
    });
    closers.push(async () => { for (const s of shells) s.stop(); stop.abort(); await server; });
  });
  const bridge = createWsBridge({ acpOnConnection: accept, hostname: '127.0.0.1', port: 0, trace: () => {} });
  const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, s) => bridge.tryUpgrade(req, s as never) ?? new Response(''), websocket: { ...bridge.websocket, close: (...a: Parameters<NonNullable<typeof bridge.websocket.close>>) => { closed++; bridge.websocket.close!(...a); } } as never });
  closers.push(() => { void http.stop(true); });
  const page = async () => {
    let up: Socket | null = null;
    const net = createServer((down) => { up = connect(http.port!, '127.0.0.1'); up.pipe(down); down.pipe(up); up.on('error', () => {}); down.on('error', () => {}); });
    await new Promise<void>((r) => { net.listen(0, '127.0.0.1', r); }); closers.push(() => { up?.destroy(); net.close(); });
    const ws = new WebSocket(`ws://127.0.0.1:${(net.address() as AddressInfo).port}/v1/acp`); ws.binaryType = 'arraybuffer'; closers.push(() => { ws.close(); });
    const heard: string[] = []; const screen = new Terminal({ cols: 80, rows: 24, scrollback: 5000, allowProposedApi: true }); // 출처: the scrollback of TerminalView.tsx
    const waiting = new Map<number, (v: Record<string, unknown>) => void>(); let bytes = 0; let id = 0; const said: string[] = [];
    ws.onmessage = (ev) => {
      const f = JSON.parse(new TextDecoder().decode(ev.data as ArrayBuffer)) as { id?: number; result?: Record<string, unknown>; params?: { update?: { content?: { text?: string } } } };
      if (f.id !== undefined) { waiting.get(f.id)?.(f.result ?? {}); return; }
      const words = f.params?.update?.content?.text ?? ''; const env = parseElanousTermEnvelope(words);
      const name = env ? undefined : /answer-(\d+);/.exec(words);
      if (name) said.push(words.includes(body(Number(name[1]), words.lastIndexOf('>') - words.indexOf('<') + 1)) ? name[0] : `${name[0]} changed`);
      if (env) heard.push(env.method);
      if (env?.method === 'terminalOutput') { bytes += env.payload.data.length; screen.write(env.payload.data); }
    };
    await new Promise((r) => { ws.onopen = r; });
    const ask = (method: string, params: unknown) => new Promise<Record<string, unknown>>((r) => {
      waiting.set(++id, r); ws.send(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
    await ask('initialize', { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
    const text = () => { const b = screen.buffer.active; return Array.from({ length: b.length }, (_, y) => b.getLine(y)!.translateToString(true).trimEnd()); };
    return { ask, text, bytes: () => bytes, up: () => up!, answers: () => said, heard: () => heard };
  };
  return { page, shells, say: (sessionId: string, i: number, size: number) => handle.notify(sessionId, { kind: 'info', title: `answer-${i};`, body: body(i, size) } as never), ended: (sessionId: string) => handle.terminalExit(sessionId, 't', 0), closed: () => closed };
}
const count = (n: number) => `awk 'BEGIN{for(i=1;i<=${n};i++)printf "%d %060d\\n",i,i}'; printf 'DONE%s' -X\r`;
const shellArgs = (sessionId: string) => ({ sessionId, terminalId: 't', cwd: tmpdir(), shell: '/bin/sh', cols: 80, rows: 24 });

test.skipIf(process.platform === 'win32')('a page that stalls while its shell prints 48 MB gets every line it can still scroll to, the same screen as the shell, and the answers sent meanwhile', async () => {
  const d = await daemon(); const page = await d.page();
  const sessionId = String((await page.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  await page.ask('terminal/spawn', shellArgs(sessionId));
  const shell = d.shells[0]!; await wait(200); page.up().pause();
  const n = 700_000; // 출처: 700,000 lines of about 70 bytes are 48 MB, three times what Bun keeps for a socket (16 MB)
  shell.write(count(n)); await until(() => shell.render().includes('DONE-X'));
  const answer = page.ask('terminal/list', { sessionId }); await wait(200);
  page.up().resume();
  expect(Object.keys(await answer).length > 0).toBe(true);
  await until(() => page.text().some((l) => l.includes('DONE-X'))); await wait(300);
  const seen = page.text();
  // eslint-disable-next-line no-control-regex
  const plain = shell.render().replace(/\x1b\[[\d;]*m/g, '').split('\n').map((l) => l.trimEnd());
  expect(seen.slice(-24)).toEqual(plain);
  const numbers = seen.map((l) => /^(\d+) 0/.exec(l)?.[1]).filter((x) => x !== undefined).map(Number);
  expect(numbers.length > 4900).toBe(true); // 출처: scrollback 5000 and the last screen
  expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => n - numbers.length + 1 + i));
  expect(page.bytes() < 12_000_000).toBe(true); // 출처: behind_kb 1 MB, network buffers, twice keep_kb 2 MB; all of it is 48 MB
}, 90_000);

test.skipIf(process.platform === 'win32')('a page that stalls does not hold back another page on the same session', async () => {
  const d = await daemon(); const asleep = await d.page(); const awake = await d.page();
  const sessionId = String((await awake.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  await asleep.ask('session/load', { sessionId, cwd: tmpdir(), mcpServers: [] });
  await asleep.ask('terminal/spawn', shellArgs(sessionId)); await awake.ask('terminal/spawn', shellArgs(sessionId));
  await wait(200); const before = asleep.bytes(); asleep.up().pause();
  d.shells[0]!.write(count(300_000));
  await until(() => awake.text().some((l) => l.includes('DONE-X')));
  const stalled = asleep.bytes() - before; asleep.up().resume();
  await until(() => asleep.text().some((l) => l.includes('DONE-X')));
  expect(asleep.bytes() - before > stalled).toBe(true);
}, 60_000);

const answers = (n: number) => Array.from({ length: n }, (_, i) => `answer-${i};`);

test.skipIf(process.platform === 'win32')('a page that stalls for 3 seconds gets all 800 chat answers in order, and its terminal ends on the right screen', async () => {
  const d = await daemon(); const page = await d.page();
  const sessionId = String((await page.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  await page.ask('terminal/spawn', shellArgs(sessionId)); await wait(200); page.up().pause();
  const t0 = Date.now(); d.shells[0]!.write(count(300_000)); let slowest = 0;
  for (let i = 0; i < 800; i++) { const t = Date.now(); await d.say(sessionId, i, 50_000); slowest = Math.max(slowest, Date.now() - t); if (i % 20 === 0) await wait(1); }
  expect(slowest < 1000).toBe(true); // 출처: the page is away for 3 seconds; whoever answers must not wait for it
  await wait(3000 - (Date.now() - t0)); page.up().resume();
  await until(() => page.answers().length >= 800 && page.text().some((l) => l.includes('DONE-X'))); await wait(300);
  expect(page.answers()).toEqual(answers(800));
  expect(page.text().slice(-24)).toEqual(d.shells[0]!.render().replace(new RegExp(`${String.fromCharCode(27)}\\[[\\d;]*m`, 'g'), '').split('\n').map((l) => l.trimEnd()));
  expect(d.closed()).toBe(0);
}, 60_000);

test('a page that never reads again loses its own connection only, and what waits for it is let go', async () => {
  const d = await daemon(); const asleep = await d.page(); const awake = await d.page();
  const sessionId = String((await awake.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  await asleep.ask('session/load', { sessionId, cwd: tmpdir(), mcpServers: [] }); asleep.up().pause();
  const n = 1600; for (let i = 0; i < n; i++) { await d.say(sessionId, i, 50_000); if (i % 10 === 0) await wait(1); } // 출처: 80 MB, more than owed_mb 64
  await until(() => awake.answers().length >= n && d.closed() === 1);
  expect(awake.answers()).toEqual(answers(n));
  expect(Object.keys(await awake.ask('terminal/list', { sessionId })).length > 0).toBe(true); expect(d.closed()).toBe(1);
}, 60_000);

test.skipIf(process.platform === 'win32')('a page that stalled hears that the shell ended after its last output, and nobody waits for that page', async () => {
  const d = await daemon(); const page = await d.page();
  const sessionId = String((await page.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  await page.ask('terminal/spawn', shellArgs(sessionId)); await wait(200); page.up().pause();
  d.shells[0]!.write(count(300_000)); await until(() => d.shells[0]!.render().includes('DONE-X'));
  const t = Date.now(); expect(await d.ended(sessionId)).toBe(true); expect(Date.now() - t < 500).toBe(true); // 출처: the page is still away
  page.up().resume(); await until(() => page.heard().includes('terminalExit')); await wait(300);
  expect(page.heard().at(-1)).toBe('terminalExit'); expect(page.text().some((l) => l.includes('DONE-X'))).toBe(true);
}, 60_000);

test('one answer larger than what Bun keeps for a socket arrives whole, and so do the answers behind it', async () => {
  const d = await daemon(); const page = await d.page();
  const sessionId = String((await page.ask('session/new', { cwd: tmpdir(), mcpServers: [] })).sessionId);
  for (const stalled of [false, true]) {
    const before = page.answers().length; if (stalled) page.up().pause();
    await d.say(sessionId, 0, 20_000_000); for (let i = 1; i < 6; i++) await d.say(sessionId, i, 50_000); // 출처: Bun keeps 16 MB; 20 MB is over it
    if (stalled) { await wait(500); page.up().resume(); }
    await until(() => page.answers().length >= before + 6); expect(page.answers().slice(before)).toEqual(answers(6));
  }
  expect(d.closed()).toBe(0);
}, 60_000);
