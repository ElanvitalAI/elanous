import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { getSecret } from '../nexus/config/secrets.js';
import { resetUserConfig } from '../user-config.js';
import { checkedAddress, createOwnToolServers, isPrivateAddress, serverIdFor, serverState } from './own-tool-servers.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'own-tools-')); setElanousConfigDir(dir); resetUserConfig(); });
afterEach(() => { resetElanousConfigDir(); resetUserConfig(); rmSync(dir, { recursive: true, force: true }); });

const at = (...ips: string[]) => async () => ips;

test('private addresses in every spelling', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.0.9', '100.99.1.1', '169.254.169.254', '0.0.0.0', '::1', '::', 'fd7a::1', 'fe80::1', '::ffff:192.168.0.9']) expect([ip, isPrivateAddress(ip)]).toEqual([ip, true]);
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) expect([ip, isPrivateAddress(ip)]).toEqual([ip, false]);
});

test('which addresses may be added', async () => {
  const code = (address: string, confirmed = false, ips = at('8.8.8.8')) => checkedAddress(address, confirmed, ips).then((url) => url, (error: { code: string }) => error.code);
  expect(await code('https://tools.example/mcp#x')).toBe('https://tools.example/mcp');
  expect(await code(' ')).toBe('address-needed');
  for (const other of ['file:///bin/sh', 'npx some-server', 'ws://a.example', 'javascript:1']) expect(await code(other)).toBe('address-not-web');
  expect(await code('http://tools.example/mcp')).toBe('https-needed');
  for (const keyed of ['https://a:b@tools.example/', 'https://tools.example/?api_key=1', 'https://tools.example/?access_token=1']) expect(await code(keyed)).toBe('address-carries-secret');
  expect(await code('https://gone.example', false, at())).toBe('address-not-found');
  // A public name that leads home is an address at home.
  expect(await code('https://tools.example/mcp', false, at('8.8.8.8', '192.168.0.9'))).toBe('confirm-private');
  for (const home of ['http://127.0.0.1:9/mcp', 'http://[::1]:9/mcp', 'http://2130706433:9/mcp', 'http://0x7f.1:9/mcp']) {
    expect(await code(home)).toBe('confirm-private');
    expect(await code(home, true)).toStartWith('http://');
  }
});

test('ids are plain letters and never one another program part uses', () => {
  expect(serverIdFor('Weather', 'https://a.example', new Set())).toBe('weather');
  expect(serverIdFor('날씨', 'https://mcp.weather.example/x', new Set())).toBe('weather');
  expect(serverIdFor('날씨', 'http://127.0.0.1:1/x', new Set(['tools']))).toBe('tools-2');
  expect(serverIdFor('Aside', 'https://a.example', new Set())).toBe('aside-2');
});

test('what the person reads for each trouble', () => {
  const keyed = { id: 'a', transport: 'http', url: 'https://a.example', bearerToken: 'ref:secret:mcp.a.key' } as const;
  const { bearerToken: _, ...bare } = keyed;
  const failed = (reasonClass?: string, reason = '') => ({ status: 'failed', toolCount: 0, reason, ...(reasonClass ? { reasonClass } : {}) }) as Parameters<typeof serverState>[1];
  expect(serverState(keyed, failed('invalid-token'))).toBe('wrong-key');
  expect(serverState(keyed, failed(undefined, 'HTTP 403 Forbidden'))).toBe('wrong-key');
  expect(serverState(bare, failed('auth-required'))).toBe('needs-key');
  expect(serverState(bare, failed('unreachable'))).toBe('not-answering');
  expect(serverState(bare, failed('not-mcp'))).toBe('not-a-tool-server');
  expect(serverState({ ...bare, enabled: false }, failed())).toBe('off');
});

test('the key is in the secret store only, foreign rows and fields stay, removal takes both away', async () => {
  const file = join(dir, 'config.json');
  writeFileSync(file, JSON.stringify({ mcp: { servers: [{ id: 'local', transport: 'stdio', command: ['a-program'], note: 'mine' }] } }));
  const connected: Array<[string, boolean]> = [];
  const servers = createOwnToolServers({ off: () => false, handle: () => undefined, connect: async (spec, id) => { connected.push([id, Boolean(spec)]); }, lookup: at('8.8.8.8') });
  const answer = await servers.add({ name: 'Weather', address: 'https://w.example/mcp', key: ' Bearer s3cret-value ' });
  expect(answer.id).toBe('weather');
  expect(JSON.stringify(answer)).not.toContain('s3cret-value');
  expect(readFileSync(file, 'utf8')).not.toContain('s3cret-value');
  expect(getSecret('mcp.weather.key')).toBe('s3cret-value');
  expect(answer.servers.map(({ id, editable, hasKey, enabled }) => ({ id, editable, hasKey, enabled }))).toEqual([
    { id: 'local', editable: false, hasKey: false, enabled: true }, { id: 'weather', editable: true, hasKey: true, enabled: true }]);
  await expect(servers.add({ name: 'weather', address: 'https://x.example/mcp' })).rejects.toThrow('name-taken');
  await expect(servers.remove('local')).rejects.toThrow('not-editable');
  await expect(servers.change('nobody', { enabled: false })).rejects.toThrow('not-found');
  expect((await servers.change('weather', { enabled: false })).servers[1]!.state).toBe('off');
  await servers.remove('weather');
  expect(getSecret('mcp.weather.key') ?? null).toBeNull();
  expect(JSON.parse(readFileSync(file, 'utf8')).mcp.servers).toEqual([{ id: 'local', transport: 'stdio', command: ['a-program'], note: 'mine' }]);
  expect(connected).toEqual([['weather', true], ['weather', true], ['weather', false]]);
});
