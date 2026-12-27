import { expect, test } from 'bun:test';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { registerRelayCommand } from './relay-cli.js';
import { serverIdFromPublicKey } from './channel.js';
import { startRelayServer } from './relay-server.js';

const raw = (key: KeyObject) => key.export({ format: 'der', type: 'spki' }).subarray(-32);

test('the shipped relay command starts with every door a verified handle pin needs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-pin-wiring-'));
  const serverId = serverIdFromPublicKey(new Uint8Array(raw(generateKeyPairSync('x25519').publicKey)));
  const file = (name: string, value: unknown) => {
    const path = join(root, name);
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    return path;
  };
  mkdirSync(join(root, 'config', 'relay'), { recursive: true, mode: 0o700 });
  const previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(join(root, 'config'));
  const signals = ['SIGINT', 'SIGTERM'] as const;
  const before = new Set(signals.flatMap(name => process.listeners(name)));
  const added = () => signals.map(name => [name, process.listeners(name).filter(listener => !before.has(listener))] as const);
  try {
    const program = new Command(); program.exitOverride(); registerRelayCommand(program);
    await program.parseAsync(['relay', 'serve', '--port', '0',
      '--trusted-host-keys', file('keys.json', { [serverId]: raw(generateKeyPairSync('ed25519').publicKey).toString('base64url') }),
      '--host-owner-members', file('owners.json', { [serverId]: 'member_wiring' }),
      '--public-dispatch-config', file('dispatch.json', { routes: [{ user: 'wiring', serverId, ownerMemberId: 'member_wiring' }] }),
      '--public-read-config', file('read.json', { apps: [] }),
      '--public-domain', 'elanous.app', '--member-required', '--member-nexus-url', 'https://members.invalid'], { from: 'user' });
    expect(added().map(([, listeners]) => listeners.length)).toEqual([1, 1]); // It started, and it can be stopped.
  } finally {
    for (const [name, listeners] of added()) for (const listener of listeners) {
      if (name === 'SIGTERM') (listener as () => void)();
      process.removeListener(name, listener as () => void);
    }
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a relay that checks handles but has no verified pin door refuses to start', () => {
  const door = () => { throw new Error('unused'); };
  expect(() => startRelayServer({ trustedHostKeys: new Map([['a'.repeat(64), 'k'.repeat(43)]]), verifyCurrentHandle: async () => true,
    autoAppRegistration: { register: door, unregister: door, pinHandle: door } })).toThrow('pinVerifiedHandle');
});
