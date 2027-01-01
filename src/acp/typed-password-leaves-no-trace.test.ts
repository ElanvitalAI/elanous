/** A password typed where the terminal shows nothing: not in our files, and its length not in our log.
 *  The app's own connection and key sender, the real server and a real shell; the password is made up. */
import { afterEach, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonClient } from '../../apps/pwa/src/lib/daemon-client';
import { createTerminalInputSender } from '../../apps/pwa/src/components/terminal/terminal-input-sender';
import { createWsBridge } from '../boot/ws-bridge.js';
import { debug } from '../debug/log.js';
import { typedLineAllowed } from '../pty-shell/typed-log.js';
import { __resetPreviewTapRegistry, findPreviewTerminalsById } from '../web-terminal/preview-tap-registry.js';
import { runAcpServer } from './server.js';
import type { AcpConnectionHandler } from './transport/index.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); __resetPreviewTapRegistry(); });

function filesWith(root: string, word: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name); let kind; try { kind = statSync(path); } catch { continue; }
    if (kind.isDirectory()) found.push(...filesWith(path, word));
    else if (kind.isFile() && readFileSync(path).includes(word)) found.push(path);
  }
  return found;
}

test.skipIf(process.platform === 'win32')('a password is in none of our files, and the log reads the same for a short and a long one', async () => {
  const lines: string[] = [];
  const say = (from: string) => (...parts: unknown[]) => { lines.push(`${from} ${parts.map((p) => (typeof p === 'function' ? JSON.stringify(p()) : typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`); };
  const server = spyOn(debug, 'log').mockImplementation(say('server') as never); const page = spyOn(console, 'debug').mockImplementation(say('app'));
  closers.push(() => { server.mockRestore(); page.mockRestore(); });
  const stop = new AbortController(); let accept!: AcpConnectionHandler;
  await new Promise<void>((resolve) => {
    const running = runAcpServer({ shutdownSignal: stop.signal, extMethodAllowlist: ['terminal/'],
      transportFactory: async (onPeer) => { accept = onPeer; resolve(); return { kind: 'in-process', address: 'typed://', close: async () => {} }; } });
    closers.push(async () => { stop.abort(); await running; });
  });
  const bridge = createWsBridge({ acpOnConnection: accept, hostname: '127.0.0.1', port: 0, trace: () => {} });
  const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, srv) => bridge.tryUpgrade(req, srv as never) ?? new Response(''), websocket: bridge.websocket as never });
  closers.push(async () => { await http.stop(true); });
  const app = new DaemonClient({ baseUrl: `http://127.0.0.1:${http.port}`, token: '', provider: 'test' } as never).connectAcp({});
  closers.push(() => app.close());
  const sessionId = await app.ready;

  /** One terminal: a word the screen shows, then a password at a question that shows nothing, all of it recorded. */
  const run = async (terminalId: string, password: string, shown: string) => {
    await app.send('terminal/spawn', { sessionId, terminalId, cwd: tmpdir(), shell: '/bin/sh' });
    const sender = createTerminalInputSender({ send: (method, params) => app.send(method, params), ready: app.ready, getSessionId: () => sessionId, terminalId, getPeerId: () => 'app', log: () => {} });
    const type = async (text: string, until: string) => {
      for (const key of text) sender.push(key);
      const shell = findPreviewTerminalsById(terminalId)[0]!.pt;
      for (let i = 0; i < 250 && !shell.render().includes(until); i++) await wait(20);
      expect(shell.render()).toContain(until); return shell.render();
    };
    await wait(150);
    await app.send('terminal/record/start', { sessionId, terminalId });
    await type(`echo ${shown}; stty -echo; printf 'pass%s: ' word; read x; stty echo; printf 'got-%s\\n' $(printf %s "$x" | wc -c)\r`, 'password: ');
    const from = lines.length;
    const screen = await type(`${password}\r`, `got-${password.length}`);
    // What the screen shows after Enter (the word «got») has its own lines; everything else is about the keys.
    const told = lines.slice(from).filter((line) => /webterm|pty|acp|terminal/.test(line) && !line.includes('terminalOutput'));
    await app.send('terminal/record/stop', { sessionId, terminalId });
    sender.dispose();
    return { screen, told };
  };
  const short = `Zq${crypto.randomUUID().slice(0, 8)}`; const long = `Zq${crypto.randomUUID()}${crypto.randomUUID()}`;
  const one = await run('t-one', short, 'SHOWN-one'); const two = await run('t-two', long, 'SHOWN-two');
  expect([one.told, two.told]).toEqual([[], []]);
  // The search itself is good: what the screen showed is found where screens and recordings are kept.
  const root = process.env.ELANOUS_STATE_DIR!;
  expect(filesWith(root, 'SHOWN-two').some((path) => path.endsWith('.cast'))).toBe(true);
  for (const password of [short, long]) {
    expect(filesWith(root, password)).toEqual([]);
    expect(one.screen + two.screen).not.toContain(password);
    expect(lines.filter((line) => line.includes(password))).toEqual([]);
  }
}, 30_000);

test('typing leaves one line for a terminal, then none for a minute', () => {
  const at = 1_000_000;
  expect([0, 1, 59_999, 60_000, 60_001].map((ms) => typedLineAllowed('test', 'a', at + ms))).toEqual([true, false, false, true, false]);
  expect(typedLineAllowed('test', 'b', at + 1)).toBe(true);
});

/** Names under which typed text travels in the terminal's files. A log call that takes one of them fails here, also for its length. */
const TYPED = /\b(text|data|input|chars|chunk|str|asString|toAppend|(?<!\.)current|previousText|markedText|composed|typed|hex|preview|pending|held|waiting|queue|dropped|bytes|key)\b/;
function typedInLog(source: string): string[] {
  const bad: string[] = [];
  for (const m of source.matchAll(/\b(?:debugLog|console\.\w+|debug\.log|\w*[lL]og(?:ger)?\.(?:trace|debug|info|notice|warning|error|critical|fault))\(/g)) {
    let i = m.index! + m[0].length; let depth = 1; let quote = ''; let code = '';
    for (; i < source.length && depth; i++) {
      const c = source[i]!;
      if (quote) {
        if (source.startsWith('\\(', i) || (quote === '`' && source.startsWith('${', i))) { const [open, close] = c === '$' ? '{}' : '()'; let d = 0; for (i++; i < source.length; i++) { if (source[i] === open) d++; if (source[i] === close && !--d) break; code += source[i]; } code += ' '; }
        else if (c === '\\') i++; else if (c === quote) quote = '';
      } else if (`'"\``.includes(c)) quote = c; else { if (c === '(') depth++; if (c === ')') depth--; code += c; }
    }
    const values = code.replace(/(?:^|[{,])\s*\w+\??:/g, ' ');
    const hit = values.match(TYPED); if (hit) bad.push(`${hit[1]}: ${source.slice(m.index!, i).replace(/\s+/g, ' ').slice(0, 220)}`);
  }
  return bad;
}

const REPO = join(import.meta.dir, '../..');
const TERMINAL_FILES = ['apps/ios/ElanousiOS/ElanousiOS/Terminal', 'apps/pwa/src/components/terminal', 'apps/pwa/src/components/terminal/ghostty', 'apps/desktop/src/features/terminal', 'src/nexus/webterm']
  .flatMap((folder) => readdirSync(join(REPO, folder)).filter((name) => /\.(swift|tsx?)$/.test(name) && !/\.test\./.test(name)).map((name) => join(folder, name)));

test('no terminal file of the iPhone app, the page or the desktop hands typed text to a log', () => {
  expect(TERMINAL_FILES.length).toBeGreaterThan(40);
  expect(TERMINAL_FILES.flatMap((file) => typedInLog(readFileSync(join(REPO, file), 'utf8')).map((line) => `${file}: ${line}`))).toEqual([]);
});

test('that check sees the forms that were there', () => {
  for (const line of [
    'koreanInputLog.info("insertText=\'\\(str, privacy: .public)\' hasMarked=\\(hasMarked)")',
    'terminalSendLog.info("send bytes=\\(data.count) hex=\\(hex, privacy: .public)")',
    "debugLog('webterm.xterm.onData', { terminalId, bytes: data.length })",
    "debugLog('webterm.modbar.send', { key, ctrl })", 'console.debug(`typed ${text}`)', "debug.log('x', 'y', () => ({ sent: p.data }))",
  ]) expect([line, typedInLog(line).length]).toEqual([line, 1]);
  expect(typedInLog("debugLog('webterm.text.data', { reason: String(e), attempt: ref.current })")).toEqual([]);
});
