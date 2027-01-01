// The doorkeeper of ADD-A-SERVER-OVER-SSH as the server runs it: only who shows the key gets through, at every request, and Elanous never sees the key.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { DOOR_HEADER, serverScript } from './remote-server-script.js';

const key = randomBytes(32).toString('base64url');
const folder = `/tmp/elanous-door-${randomBytes(16).toString('hex')}`; // a socket's path must be short
const seen: Array<{ path: string; key: string | null }> = [];
let server: ReturnType<typeof Bun.serve>, door: ChildProcess;

beforeAll(async () => {
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(request) {
    seen.push({ path: new URL(request.url).pathname, key: request.headers.get(DOOR_HEADER) });
    const body = await request.arrayBuffer();
    return new Response(`${body.byteLength} bytes`);
  } });
  const code = /-e '([^']*)'/u.exec(serverScript())![1]!;
  door = spawn(process.execPath, ['-e', code, folder, createHash('sha256').update(key).digest('hex'), String(server.port)], { stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise<void>((ready) => door.stdout!.on('data', (part) => { if (String(part).includes('door')) ready(); }));
});
afterAll(() => { door.kill(); server.stop(true); });

/** Raw words to the door; the status of each answer once it closes or falls silent. */
const say = (text: string): Promise<string[]> => new Promise((done) => {
  let heard = '';
  const way = connect(`${folder}/s`, () => way.write(text));
  way.setTimeout(1_500, () => way.destroy());
  way.on('data', (part) => { heard += part; }).on('error', () => undefined).on('close', () => done([...heard.matchAll(/HTTP\/1\.1 (\d{3})/gu)].map((row) => row[1]!)));
});
const get = (path: string, ...headers: string[]): string => [`GET ${path} HTTP/1.1`, 'Host: x', ...headers, '', ''].join('\r\n');
const shown = `X-Elanous-Door: ${key}`;

test('without the key nothing gets through, whatever it claims', async () => {
  expect(await say(get('/none', 'Sec-Fetch-Site: same-origin', 'Origin: http://x'))).toEqual(['401']);
  expect(await say(get('/wrong', 'X-Elanous-Door: something'))).toEqual(['401']);
  expect(await say(get('/twice', 'X-Elanous-Door: something', shown))).toEqual(['400']);
  expect(await say(get('/folded', 'A: b', ` ${shown}`))).toEqual(['400']);
  expect(seen).toEqual([]);
});

test('with the key it gets through, and the key stays at the door', async () => {
  expect(await say(`POST /with HTTP/1.1\r\nHost: x\r\n${shown}\r\nContent-Length: 5\r\n\r\nhello`)).toEqual(['200']);
  expect(seen).toEqual([{ path: '/with', key: null }]);
});

test('every request of a connection shows the key', async () => {
  expect((await say(get('/first', shown) + get('/second'))).at(-1)).toBe('401');
  expect(seen.some((row) => row.path === '/second')).toBe(false);
});

test('only this person opens its folder, and it goes with the ssh', async () => {
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  const gone = new Promise((done) => door.once('close', done));
  door.stdin!.end();
  await gone;
  expect(existsSync(folder)).toBe(false);
});
