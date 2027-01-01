// PHONE-SHELL-KEPT — a real service in a process of its own that is killed in the middle, over real sockets.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { claimPhoneInvite, makePhoneInvite } from '../auth/phone-keys.js';
import { parseElanousTermEnvelope } from '../acp/elanous-extensions.js';

const SRC = join(import.meta.dir, '..');
const SERVICE = `
import { runAcpServer } from ${JSON.stringify(join(SRC, 'acp/server.ts'))};
import { createWsBridge } from ${JSON.stringify(join(SRC, 'boot/ws-bridge.ts'))};
import { debug } from ${JSON.stringify(join(SRC, 'debug/log.ts'))};
import { matchPhoneKey } from ${JSON.stringify(join(SRC, 'auth/phone-keys.ts'))};
let accept;
debug.registerSink({ name: 'test', emit: (e) => { if (e.category === 'webterm.phone-shell') console.log('log ' + JSON.stringify([e.event, e.data])); } });
void runAcpServer({ extMethodAllowlist: ['terminal/'], transportFactory: async (onPeer) => { accept = onPeer; return { kind: 'in-process', address: 'phone://', close: async () => {} }; } });
while (!accept) await Bun.sleep(10); // wait-reason: the server gives its door a moment later
const wsAuthVerifier = { verify: ({ token }) => {
  if (token === 'page') return { ok: true };
  if (token.startsWith('app')) return { ok: true, phone: { id: token, device: 'device' } };
  const phone = matchPhoneKey(token);
  return phone ? { ok: true, phone: { id: phone.id } } : { ok: false, reason: 'bad-token' };
} };
const bridge = createWsBridge({ acpOnConnection: accept, wsAuthVerifier, hostname: '127.0.0.1', port: 0, trace: () => {} });
const http = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (req, s) => bridge.tryUpgrade(req, s) ?? new Response(''), websocket: bridge.websocket });
console.log('port ' + http.port);
`;

const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) try { close(); } catch { /* gone */ } });
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (is: () => boolean, ms = 20_000): Promise<void> => { const end = Date.now() + ms; while (!is()) { if (Date.now() > end) throw new Error(`not in time: ${is}`); await Bun.sleep(30); } }; // wait-reason: another process does the work

/** A home of its own. Under /tmp: a socket's path has at most 103 bytes. */
function home() {
  const dir = mkdtempSync('/tmp/phs-');
  closers.push(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, ELANOUS_STATE_DIR: dir, SHELL: '/bin/sh', ELANOUS_SKIP_LOGIN_ENV: '1' };
  const folder = join(dir, 'phone-shells/els/holders');
  closers.push(() => { for (const file of files()) if (file.endsWith('.json')) { const { holderPid } = JSON.parse(readFileSync(join(folder, file), 'utf8')) as { holderPid?: number }; if (holderPid) process.kill(holderPid, 'SIGTERM'); } });
  const files = (): string[] => { try { return readdirSync(folder); } catch { return []; } };
  const key = (name: string) => claimPhoneInvite(makePhoneInvite({ dir }).code, name, { dir })!;
  const service = async () => {
    const child = Bun.spawn([process.execPath, '-e', SERVICE], { env, stdout: 'pipe', stderr: 'inherit' });
    closers.push(() => child.kill('SIGKILL'));
    let said = '';
    void (async () => { for await (const part of child.stdout) said += new TextDecoder().decode(part); })();
    await until(() => /port \d+\n/.test(said));
    const notes = (): [string, Record<string, unknown>][] => said.split('\n').filter((l) => l.startsWith('log ')).map((l) => JSON.parse(l.slice(4)));
    return { notes, port: Number(/port (\d+)/.exec(said)![1]), kill: async () => { child.kill('SIGKILL'); await child.exited; } };
  };
  return { dir, env, folder, files, key, service };
}

async function line(port: number, token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/acp`, [`bearer.${token}`]); ws.binaryType = 'arraybuffer'; closers.push(() => ws.close());
  const waiting = new Map<number, (v: Record<string, unknown>) => void>(); let id = 0; let text = ''; let at = 0; const ends: string[] = [];
  ws.onmessage = (ev) => {
    const f = JSON.parse(new TextDecoder().decode(ev.data as ArrayBuffer)) as { id?: number; result?: Record<string, unknown>; params?: { update?: { content?: { text?: string } } } };
    if (f.id !== undefined) { waiting.get(f.id)?.(f.result ?? {}); return; }
    const env = parseElanousTermEnvelope(f.params?.update?.content?.text ?? '');
    if (env?.method === 'terminalOutput') { text += env.payload.data; at = (env.payload as { at?: number }).at ?? at; }
    if (env?.method === 'terminalExit') ends.push(env.payload.terminalId);
  };
  await new Promise((done, no) => { ws.onopen = done; ws.onerror = no; });
  const ask = (method: string, params: unknown) => new Promise<Record<string, unknown>>((done) => { waiting.set(++id, done); ws.send(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  await ask('initialize', { protocolVersion: 1, clientCapabilities: { _meta: { elanous: { term: { terminalOutput: true, terminalExit: true } } } } });
  const sessionId = String((await ask('session/new', { cwd: '/tmp', mcpServers: [] })).sessionId);
  let n = 0;
  return {
    close: (code?: number, reason?: string) => ws.close(code, reason), drop: () => (ws as WebSocket & { terminate(): void }).terminate(),
    ask, text: () => text, at: () => at, ends,
    spawn: (terminalId: string, readUpTo: unknown = null) => ask('terminal/spawn', { sessionId, terminalId, cwd: '/tmp', cols: 80, rows: 24, fit: true, screen: true, outlive: true, readUpTo, writer: 'w' }),
    type: (terminalId: string, data: string, number = ++n) => ask('terminal/input', { sessionId, terminalId, data, writer: 'w', n: number }),
    end: (terminalId: string) => ask('terminal/destroy', { sessionId, terminalId }),
  };
}
const pidIn = (text: string): number => Number(/pid-(\d+)/.exec(text)?.[1] ?? 0);

test.skipIf(process.platform === 'win32')('a phone finds its shell, its half-typed line and what was printed after the service was killed; nobody else reaches it', async () => {
  const h = home(), a = h.key('a'), b = h.key('b');
  const one = await h.service(), phone = await line(one.port, a.key);
  const first = await phone.spawn('tab');
  expect(typeof first.shell).toBe('string');
  await phone.type('tab', 'echo pid-$$; (sleep 2; echo while-away)&\r');
  await until(() => pidIn(phone.text()) > 0);
  const pid = pidIn(phone.text());
  await phone.type('tab', 'echo half-');
  await until(() => phone.text().endsWith('echo half-'));
  const readUpTo = { shell: first.shell, at: phone.at() };

  // Only the owner sees the folder, and nothing of the screen is on the disk.
  expect(statSync(join(h.dir, 'phone-shells')).mode & 0o777).toBe(0o700);
  expect(statSync(h.folder).mode & 0o777).toBe(0o700);
  expect(h.files().map((f) => f.replace(/^ph-[0-9a-f]{16}/, '')).sort()).toEqual(['.json', '.sock']);

  await one.kill();
  expect(alive(pid)).toBe(true);
  await Bun.sleep(2_500); // wait-reason: the shell prints while no service runs
  const two = await h.service(), again = await line(two.port, a.key);
  const back = await again.spawn('tab', readUpTo);
  expect(back).toMatchObject({ status: 'attached', shell: first.shell, typed: 2 });
  expect(String(back.missed)).toContain('while-away');
  expect((await again.type('tab', 'echo half-', 2)).bytes).toBe(0); // sent again by a phone that did not hear the answer
  await again.type('tab', 'done-$$\r', 3);
  await until(() => again.text().includes(`half-done-${pid}`));

  for (const key of [b.key, 'page']) {
    const other = await line(two.port, key);
    expect((await other.spawn('tab')).error).toBe('unknown_terminal');
    expect((await other.type('tab', 'echo no\r')).delivered).toBe(false);
    expect((await other.end('tab')).destroyed).toBe(false);
  }
  // A second tab is a usual shell: one kept shell for each phone.
  expect((await again.spawn('second')).status).toBe('spawned');

  // iOS ended the app meanwhile. It starts with a new tab, has read nothing, and gets the screen; the old line may still seem open.
  const started = await line(two.port, a.key), screen = await started.spawn('new-tab');
  expect(screen).toMatchObject({ status: 'attached', shell: first.shell });
  expect(String(screen.screen)).toContain(`half-done-${pid}`);
  await started.type('new-tab', 'echo goes-on-$$\r', 4);
  await until(() => started.text().includes(`goes-on-${pid}`));
  expect(h.files().length).toBe(2);

  // «phone end» on the computer.
  const ended = Bun.spawnSync([process.execPath, '-e', `const { answerPhone } = await import(${JSON.stringify(join(SRC, 'cli/phone.ts'))}); console.log(JSON.stringify(await answerPhone('end', ${JSON.stringify(a.phone.id)})));`], { env: h.env });
  expect(ended.stdout.toString()).toContain('"ok":true');
  await until(() => !alive(pid));
  await until(() => h.files().length === 0);
}, 90_000);

test.skipIf(process.platform === 'win32')('closing the tab ends the shell; an app installed again on the same device takes the shell over; a shell that is gone is told as a new one', async () => {
  const h = home(), service = await h.service();
  const old = await line(service.port, 'app1');
  const first = await old.spawn('t1');
  await old.type('t1', 'echo pid-$$\r');
  await until(() => pidIn(old.text()) > 0);
  const pid = pidIn(old.text());
  const now = await line(service.port, 'app2'), taken = await now.spawn('t2');
  expect(taken).toMatchObject({ status: 'attached', shell: first.shell });
  expect(String(taken.screen)).toContain(`pid-${pid}`);
  await until(() => old.ends.includes('t1'));

  // The computer started again: the process is gone, its files are still there.
  const [meta] = h.files().filter((f) => f.endsWith('.json'));
  const { holderPid } = JSON.parse(readFileSync(join(h.folder, meta!), 'utf8')) as { holderPid: number };
  process.kill(holderPid, 'SIGKILL'); try { process.kill(pid, 'SIGKILL'); } catch { /* it went with its keeper */ }
  await until(() => now.ends.includes('t2'));
  const fresh = await now.spawn('t2', { shell: first.shell, at: 5 });
  expect(typeof fresh.shell === 'string' && fresh.shell !== first.shell).toBe(true);
  await now.type('t2', 'echo new-pid-$$\r');
  await until(() => pidIn(now.text().split('new-').at(-1)!) > 0);
  const next = pidIn(now.text().split('new-').at(-1)!);
  expect(alive(next)).toBe(true);

  expect((await now.end('t2')).destroyed).toBe(true);
  await until(() => !alive(next));
  await until(() => h.files().length === 0);
}, 90_000);

test.skipIf(process.platform === 'win32')('a phone that leaves its shell is written down once: when, how, how long, and nothing else', async () => {
  const h = home(), a = h.key('a'), service = await h.service(), left = () => service.notes().filter(([event]) => event === 'left').map(([, data]) => data);
  const one = await line(service.port, a.key), first = await one.spawn('tab');
  await one.type('tab', 'echo secret-words\r'); await until(() => one.text().includes('secret-words'));
  const beside = await line(service.port, a.key); beside.close(); // the page's own line of the same phone says nothing about the terminal
  one.close(1000, 'words of the phone'); await until(() => left().length === 1);
  expect(left()[0]).toEqual({ name: expect.stringMatching(/^ph-/), terminalId: 'tab', how: 'closed', code: 1000, seconds: expect.any(Number) });
  const two = await line(service.port, a.key); expect(await two.spawn('tab', { shell: first.shell, at: 0 })).toMatchObject({ shell: first.shell });
  expect(service.notes().map(([event]) => event)).toEqual(['joined', 'left', 'back']);
  two.drop(); await until(() => left().length === 2); expect(left()[1]).toMatchObject({ how: 'lost', code: 1006 });
  const three = await line(service.port, a.key); await three.spawn('tab');
  await three.end('tab'); await until(() => h.files().length === 0); three.close(); await Bun.sleep(300); // wait-reason: a wrong line would come now
  expect(left().length).toBe(2); expect(JSON.stringify(service.notes())).not.toMatch(/secret-words|words of the phone/);
}, 90_000);
