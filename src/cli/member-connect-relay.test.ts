import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { connectMemberRelay } from './member-connect-relay.js';
import { readRelayMemberKeyId } from '../relay/member-key-binding.js';

const synthetic = { id: '11111111-1111-4111-8111-111111111111', key: 'emk_syntheticOnly' };
// Enrollment writes the binding using the process config root.
function useConfigRoot(root: string) {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root);
  return () => previous ? setElanousConfigDir(previous, source) : resetElanousConfigDir();
}

async function checkEnrollment(checkFiles: (paths: string[]) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'connect-relay-')));
  const restore = useConfigRoot(root);
  try {
    writeFileSync(join(root, 'config.json'), JSON.stringify({ llm: { provider: 'fixture' }, nexus: { relay: { enabled: false, url: 'wss://relay.example.test/host' } } }));
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.elanous.ai/v1/member/keys');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer aps_synthetic');
      expect(init?.redirect).toBe('error'); expect(init?.credentials).toBe('omit');
      expect(JSON.parse(String(init?.body))).toEqual({ name: 'local-relay' });
      return Response.json(synthetic, { status: 201 });
    }) as typeof fetch;
    await connectMemberRelay({ configDir: root, sessionToken: 'aps_synthetic', fetchImpl });
    const config = JSON.parse(readFileSync(join(root, 'config.json'), 'utf8'));
    expect(config.llm).toEqual({ provider: 'fixture' });
    expect(config.nexus.relay).toMatchObject({ enabled: false, url: 'wss://relay.example.test/host', memberNexusUrl: 'https://api.elanous.ai' });
    const file = config.nexus.relay.memberKeyFile;
    expect(readFileSync(file, 'utf8').trim()).toBe(synthetic.key);
    const bindingPath = file + '.binding.json';
    checkFiles([file, bindingPath, join(root, 'config.json')]);
    expect(readFileSync(bindingPath, 'utf8')).not.toContain(synthetic.key);
    expect(readRelayMemberKeyId(root, { configDir: root, profile: root })).toBe(synthetic.id);
    expect(readFileSync(join(root, 'config.json'), 'utf8')).not.toContain(synthetic.key);
  } finally { restore(); rmSync(root, { recursive: true, force: true }); }
}

test('new server key is delivered to a private file and config preserves unrelated settings', () =>
  checkEnrollment(([file, binding, config]) => {
    const root = dirname(config);
    expect(dirname(realpathSync(file))).toBe(root);
    expect(dirname(realpathSync(binding))).toBe(root);
    const outside = mkdtempSync(join(root, 'other-'));
    expect(readRelayMemberKeyId(root, { platform: 'win32', configDir: outside, profile: outside })).toBeUndefined();
  }));

test.skipIf(process.platform === 'win32')('POSIX enrollment files are 0600', () =>
  checkEnrollment(paths => {
    for (const path of paths) expect(statSync(path).mode & 0o777).toBe(0o600);
  }));

test('denied/forged issuance, unsafe config and existing credentials never silently replace relay settings', async () => {
  for (const mode of ['denied', 'forged', 'existing', 'symlink'] as const) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'connect-relay-refuse-')));
    const config = join(root, 'config.json');
    const lstat = fs.lstatSync;
    const dangling = mode === 'symlink' && process.platform === 'win32' ? spyOn(fs, 'lstatSync') : undefined;
    try {
      if (mode === 'existing') writeFileSync(config, '{"nexus":{"relay":{"memberKeyFile":"existing-private-file"}}}');
      if (dangling) {
        // open sees ENOENT, but lstat still sees the entry. No Windows link privilege needed.
        const entry = lstat(root);
        entry.isSymbolicLink = () => true;
        dangling.mockImplementation(((path: string) => path === config ? entry : lstat(path)) as typeof lstat);
      } else if (mode === 'symlink') symlinkSync(join(root, 'missing'), config);
      let networkCalls = 0;
      const fetchImpl = (async () => {
        networkCalls += 1;
        return mode === 'denied' ? Response.json({}, { status: 401 })
          : Response.json(mode === 'forged' ? { ...synthetic, key: 'not-issued' } : synthetic, { status: 201 });
      }) as unknown as typeof fetch;
      await expect(connectMemberRelay({ configDir: root, sessionToken: 'aps_synthetic', fetchImpl })).rejects.toThrow('안전하게 연결');
      expect(readdirSync(root).some(name => name.endsWith('.key'))).toBe(false);
      expect(readdirSync(root).some(name => name.endsWith('.binding.json'))).toBe(false);
      if (mode === 'existing' || mode === 'symlink') {
        // MEMBER-KEY-RETRY-ORDER: pre-check refuses before calling POST /v1/member/keys (zero orphan keys).
        expect(networkCalls).toBe(0);
      }
      if (mode === 'existing') expect(readFileSync(config, 'utf8')).toContain('existing-private-file');
      if (mode === 'symlink') expect(existsSync(join(root, 'missing'))).toBe(false);
    } finally { dangling?.mockRestore(); rmSync(root, { recursive: true, force: true }); }
  }
});

test('MEMBER-KEY-RETRY-ORDER: concurrent race after fake 201 revokes the orphan server key and preserves winner', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'connect-relay-race-')));
  const restore = useConfigRoot(root);
  const requests: Array<{ method: string; url: string; auth: string | null }> = [];
  try {
    const configPath = join(root, 'config.json');
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? 'GET').toUpperCase();
      requests.push({
        method,
        url: String(url),
        auth: new Headers(init?.headers).get('authorization'),
      });
      if (method === 'POST' && String(url) === 'https://api.elanous.ai/v1/member/keys') {
        // Simulate a rival retry completing enrollment while our POST is in flight.
        writeFileSync(configPath, JSON.stringify({ nexus: { relay: { memberKeyFile: '/winner.key', memberNexusUrl: 'https://api.elanous.ai' } } }), { mode: 0o600 });
        return Response.json(synthetic, { status: 201 });
      }
      if (method === 'DELETE' && String(url) === `https://api.elanous.ai/v1/member/keys/${synthetic.id}`) {
        return Response.json({ revoked: true }, { status: 200 });
      }
      throw new Error(`unexpected request ${method} ${String(url)}`);
    }) as typeof fetch;

    await expect(connectMemberRelay({ configDir: root, sessionToken: 'aps_syntheticRace', fetchImpl })).rejects.toThrow('안전하게 연결');

    expect(requests).toEqual([
      { method: 'POST', url: 'https://api.elanous.ai/v1/member/keys', auth: 'Bearer aps_syntheticRace' },
      { method: 'DELETE', url: `https://api.elanous.ai/v1/member/keys/${synthetic.id}`, auth: 'Bearer aps_syntheticRace' },
    ]);
    expect(readdirSync(root).some(name => name.endsWith('.key'))).toBe(false);
    expect(readdirSync(root).some(name => name.endsWith('.binding.json'))).toBe(false);
    expect(JSON.parse(readFileSync(configPath, 'utf8')).nexus.relay.memberKeyFile).toBe('/winner.key');
  } finally { restore(); rmSync(root, { recursive: true, force: true }); }
});
