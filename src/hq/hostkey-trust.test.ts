import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  distributeStandbyHostKey,
  ensureHqHostKeySigner,
  generateHostKeySigner,
  installSignedStandbyHostKeyToKnownHosts,
  mergeKnownHostsEntry,
  normalizeSshHostPublicKey,
  signStandbyHostKey,
  verifySignedStandbyHostKey,
} from './hostkey-trust.js';
import { parseLease } from './lease.js';
import { transferHq } from './transfer.js';
import { drill } from '../../test/hq-fixtures/transfer-fixture.js';

const SAMPLE_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIStandbyHostKeyMaterial000000000000000000';
const OTHER_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIRotatedHostKeyMaterial000000000000000000';

test('signStandbyHostKey + verifySignedStandbyHostKey accept valid bundle and reject tampering/expiry/untrusted signers', () => {
  const signer = generateHostKeySigner();
  const untrusted = generateHostKeySigner();
  const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
  const bundle = signStandbyHostKey({
    version: 1,
    host: 'standby-hq',
    hostAliases: ['standby-hq.tailnet.ts.net', 'standby-hq'],
    publicKey: `${SAMPLE_KEY} root@standby-hq`,
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 60_000).toISOString(),
    generation: 8,
  }, signer);

  expect(bundle.payload.hostAliases).toEqual(['standby-hq.tailnet.ts.net']);
  expect(bundle.payload.publicKey).toBe(SAMPLE_KEY);
  expect(verifySignedStandbyHostKey(bundle, [signer.publicKeyPem], nowMs).ok).toBe(true);

  // Tampered host or key
  expect(verifySignedStandbyHostKey({ ...bundle, payload: { ...bundle.payload, host: 'evil-hq' } }, [signer.publicKeyPem], nowMs).ok).toBe(false);
  expect(verifySignedStandbyHostKey({ ...bundle, payload: { ...bundle.payload, publicKey: OTHER_KEY } }, [signer.publicKeyPem], nowMs).ok).toBe(false);

  // Untrusted signer or empty trusted list
  expect(verifySignedStandbyHostKey(bundle, [untrusted.publicKeyPem], nowMs).ok).toBe(false);
  expect(verifySignedStandbyHostKey(bundle, [], nowMs).ok).toBe(false);

  // Expired bundle
  expect(verifySignedStandbyHostKey(bundle, [signer.publicKeyPem], nowMs + 60_000).ok).toBe(false);

  // Newline injection rejected
  expect(normalizeSshHostPublicKey(`${SAMPLE_KEY}\nevil ssh-ed25519 AAAA`)).toBeNull();
});

test('installSignedStandbyHostKeyToKnownHosts is idempotent, preserves other hosts, and updates rotated keys with 0600 mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-kh-'));
  try {
    const kh = join(dir, '.ssh', 'known_hosts');
    const signer = generateHostKeySigner();
    const nowMs = Date.parse('2026-12-25T12:00:00.000Z');
    const bundle1 = signStandbyHostKey({
      version: 1,
      host: 'standby-hq',
      hostAliases: [],
      publicKey: SAMPLE_KEY,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      generation: 7,
    }, signer);

    const first = installSignedStandbyHostKeyToKnownHosts(kh, bundle1, [signer.publicKeyPem], nowMs);
    expect(first).toEqual({ ok: true, changed: true });
    expect(statSync(kh).mode & 0o777).toBe(0o600);
    expect(readFileSync(kh, 'utf8')).toBe(`standby-hq ${SAMPLE_KEY}\n`);

    // Repeated state: no duplicate line, changed=false
    const second = installSignedStandbyHostKeyToKnownHosts(kh, bundle1, [signer.publicKeyPem], nowMs);
    expect(second).toEqual({ ok: true, changed: false });
    expect(readFileSync(kh, 'utf8')).toBe(`standby-hq ${SAMPLE_KEY}\n`);

    // Preserve unrelated host while rotating standby-hq
    writeFileSync(kh, `other-server ${OTHER_KEY}\nstandby-hq ${SAMPLE_KEY}\n`, { mode: 0o600 });
    const bundle2 = signStandbyHostKey({
      version: 1,
      host: 'standby-hq',
      hostAliases: [],
      publicKey: OTHER_KEY,
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      generation: 8,
    }, signer);
    const third = installSignedStandbyHostKeyToKnownHosts(kh, bundle2, [signer.publicKeyPem], nowMs);
    expect(third).toEqual({ ok: true, changed: true });
    expect(readFileSync(kh, 'utf8')).toBe(`other-server ${OTHER_KEY}\nstandby-hq ${OTHER_KEY}\n`);
    expect(mergeKnownHostsEntry('', ['a', 'b'], SAMPLE_KEY).next).toBe(`a ${SAMPLE_KEY}\nb ${SAMPLE_KEY}\n`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ensureHqHostKeySigner is idempotent across repeated calls', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-signer-'));
  try {
    const a = ensureHqHostKeySigner(dir);
    const b = ensureHqHostKeySigner(dir);
    expect(a).toEqual(b);
    expect(existsSync(join(dir, 'hq', 'hostkey-signer.pkcs8.pem'))).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('distributeStandbyHostKey stops on an unreadable key or a refused signature; a server that is off is only named', () => {
  const signer = generateHostKeySigner();
  const base = { standbyHost: 'standby-hq', generation: 7, servers: ['srv-1', 'srv-2', 'srv-3', '-bad'], signer };
  const emptyKey = distributeStandbyHostKey({ ...base, readStandbyHostKey: () => '', installOnServers: () => { throw new Error('not reached'); } });
  expect(emptyKey.ok).toBe(false);

  const some = distributeStandbyHostKey({
    ...base,
    readStandbyHostKey: () => SAMPLE_KEY,
    installOnServers: () => new Map([['srv-1', { ok: true }], ['srv-2', { ok: false, detail: 'disk full' }]]),
  });
  expect(some.ok).toBe(true);
  expect(some.installed).toEqual(['srv-1']);
  expect(some.left).toEqual([{ server: '-bad', why: 'invalid server name' }, { server: 'srv-2', why: 'disk full' }, { server: 'srv-3', why: 'no answer' }]);

  const refused = distributeStandbyHostKey({
    ...base,
    readStandbyHostKey: () => SAMPLE_KEY,
    installOnServers: () => new Map([['srv-1', { ok: true }], ['srv-2', { ok: false, detail: 'untrusted signature' }]]),
  });
  expect(refused.ok).toBe(false);
  expect(refused.measurement).toContain('signature refused by srv-2');

  const broken = distributeStandbyHostKey({ ...base, readStandbyHostKey: () => SAMPLE_KEY, installOnServers: () => { throw new Error('no xargs'); } });
  expect(broken).toMatchObject({ ok: true, installed: [] });
  expect(broken.left).toHaveLength(4);
});

test('transferHq stops before the lease switch when the new HQ key cannot be read, and previews without sending', () => {
  const f = drill();
  try {
    const failed = transferHq('promote', true, {
      ...f.deps,
      servers: ['srv-1', 'srv-2'],
      hostKeySigner: generateHostKeySigner(),
      run: (host, script, input) => script.includes('ssh_host_ed25519_key.pub') ? { status: 1, stdout: '', stderr: 'no readable ssh host public key' } : f.deps.run(host, script, input),
    });
    expect(failed.ok).toBe(false);
    expect(parseLease(f.store.read().raw)?.holder).toBe('MacBookProM5');
    expect(failed.steps.at(-1)).toMatchObject({ step: '⑤a distribute standby host key', status: 'failed' });

    const dry = transferHq('promote', false, {
      ...f.deps,
      servers: ['srv-1', 'srv-2', 'msb1'],
    });
    expect(dry.ok).toBe(true);
    expect(dry.steps.find((s) => s.step === '⑤a distribute standby host key')).toMatchObject({
      status: 'ready',
      measurement: 'dry-run: would distribute signed host key for msb1 to 2 server(s)',
    });
  } finally {
    f.cleanup();
  }
});
