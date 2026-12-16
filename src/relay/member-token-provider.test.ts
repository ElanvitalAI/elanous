import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelayMemberTokenProvider, readRelayMemberKeyFile } from './member-token-provider';

const serverId = 'a'.repeat(64);
// 출처: src/relay/member-token-provider.ts mintTimeoutMsForTesting의 abort-timer 계약. 이 값은 시험용 짧은 타이머다.
const RELAY_MINT_TEST_TIMEOUT_MS = 15;

test('mints a fresh relay.connect token bound to the requested host without URL credential leakage', async () => {
  const requests: Request[] = [];
  let keysRead = 0;
  const provider = createRelayMemberTokenProvider({ nexusUrl: 'https://hq.example.test/',
    readMemberKey: () => { keysRead++; return 'emk_private'; },
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init));
      return new Response(JSON.stringify({ token: 'emt_fresh' }), { status: 201 });
    }) as typeof fetch,
  });
  expect(await provider(serverId)).toBe('emt_fresh');
  expect(await provider(serverId)).toBe('emt_fresh');
  expect(keysRead).toBe(2);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    expect(request.url).toBe('https://hq.example.test/v1/tokens');
    expect(request.headers.get('authorization')).toBe('Bearer emk_private');
    expect(await request.json()).toEqual({ scopes: ['relay.connect'], ttlSec: 600, audience: serverId });
  }
});

test('fails closed on unsafe origins, invalid audience, and rejected mint without echoing a key', async () => {
  expect(() => createRelayMemberTokenProvider({ nexusUrl: 'http://hq.example.test/', readMemberKey: () => 'emk_private' })).toThrow('HTTPS origin');
  const rejected = createRelayMemberTokenProvider({ nexusUrl: 'https://hq.example.test/', readMemberKey: () => 'emk_private',
    fetchImpl: (async () => new Response('denied', { status: 401 })) as unknown as typeof fetch });
  await expect(rejected('wrong')).rejects.toThrow('invalid relay serverId');
  await expect(rejected(serverId)).rejects.toThrow('relay member token mint rejected');
});

test('a stalled member-token mint is bounded and cancellation aborts the request', async () => {
  const signals: AbortSignal[] = [];
  const provider = createRelayMemberTokenProvider({ nexusUrl: 'https://hq.example.test/',
    readMemberKey: () => 'emk_private', mintTimeoutMsForTesting: RELAY_MINT_TEST_TIMEOUT_MS,
    fetchImpl: (async (_input, init) => {
      signals.push(init!.signal!);
      return await new Promise<Response>(() => {});
    }) as typeof fetch,
  });
  await expect(provider(serverId)).rejects.toThrow('relay member token mint failed');
  expect(signals[0]?.aborted).toBe(true);

  const controller = new AbortController();
  const pending = provider(serverId, controller.signal);
  for (let attempt = 0; attempt < 10 && signals.length < 2; attempt += 1) await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toThrow('relay member token mint failed');
  expect(signals[1]?.aborted).toBe(true);
});

test('reads only a private regular member key file', () => {
  const root = fs.realpathSync(mkdtempSync(join(tmpdir(), 'relay-member-key-')));
  try {
    const key = join(root, 'key');
    writeFileSync(key, 'emk_testMemberKey\n', { mode: 0o600 });
    expect(readRelayMemberKeyFile(key, { configDir: root, profile: root })).toBe('emk_testMemberKey');
    expect(() => readRelayMemberKeyFile(root, { configDir: root, profile: root })).toThrow('relay member key unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.skipIf(process.platform === 'win32')('POSIX rejects symlinks and permissive member keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-member-key-'));
  try {
    const key = join(root, 'key');
    writeFileSync(key, 'emk_testMemberKey\n', { mode: 0o600 });
    const link = join(root, 'link');
    symlinkSync(key, link);
    expect(() => readRelayMemberKeyFile(link)).toThrow('relay member key unavailable');
    const broad = join(root, 'broad');
    writeFileSync(broad, 'emk_testMemberKey\n', { mode: 0o644 });
    fs.chmodSync(broad, 0o644); // A restrictive umask can turn the requested creation mode into 0600.
    expect(() => readRelayMemberKeyFile(broad)).toThrow('relay member key unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('r4 Windows relay key needs no POSIX flags and rejects links', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-win-'));
  try {
    const file = join(root, 'key');
    const options = { platform: 'win32', constants: { O_RDONLY: 0 }, configDir: root } as const;
    writeFileSync(file, 'emk_fixture', { mode: 0o644 });
    expect(readRelayMemberKeyFile(file, options).length).toBe(11);
    const linked = fs.lstatSync(file);
    linked.isSymbolicLink = () => true;
    const stat = spyOn(fs, 'lstatSync');
    try {
      stat.mockReturnValueOnce(linked);
      expect(() => readRelayMemberKeyFile(file, options)).toThrow('unavailable');
      expect(stat).toHaveBeenCalledWith(file);
    } finally { stat.mockRestore(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('r4 relay refuses outside both roots', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-size-'));
  try {
    const file = join(root, 'key');
    fs.mkdirSync(join(root, 'other'));
    fs.mkdirSync(join(root, 'config'));
    const options = { platform: 'win32', profile: join(root, 'other'), configDir: join(root, 'config') } as const;
    writeFileSync(file, 'emk_fixture', { mode: 0o600 });
    expect(() => readRelayMemberKeyFile(file, options)).toThrow('unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('r4 oversized relay file is rejected even with valid trimmed content', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-size-'));
  try {
    const file = join(root, 'key');
    const options = { platform: 'win32' } as const;
    writeFileSync(file, 'emk_fixture'.padEnd(4097), { mode: 0o600 });
    expect(() => readRelayMemberKeyFile(file, { ...options, profile: root })).toThrow('unavailable');
    expect(() => readRelayMemberKeyFile(file)).toThrow('unavailable');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('r6 relay rejects growth beyond 4 KiB after fstat', () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-growth-'));
  const path = join(root, 'member.key');
  const stat = spyOn(fs, 'fstatSync');
  try {
    writeFileSync(path, 'emk_Fixture', { mode: 0o600 });
    stat.mockReturnValueOnce(fs.statSync(path));
    fs.appendFileSync(path, ' '.repeat(4096));
    expect(() => readRelayMemberKeyFile(path, { configDir: root, profile: root })).toThrow('relay member key unavailable');
  } finally { stat.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});
