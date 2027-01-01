import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptSecretBundle, encryptSecretBundle } from '../nexus/config/secrets/transfer.js';
import { createDeviceList, doorKeys, rightsFor } from './device-list.js';
import { createDeviceDoor } from './door.js';
import { makeSpareBackup, openSpareBackup, useSpareBackup } from './spare.js';

test('backup seals the door files and rejects a wrong word without changing them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'device-spare-'));
  try {
    const dir = join(root, 'config'); mkdirSync(dir);
    await doorKeys(dir);
    const device = createDeviceList(dir, () => 123456).add('Tablet', 'ipad', rightsFor('ipad'))!;
    const key = readFileSync(join(dir, 'device-door-key.json'), 'utf8');
    const devices = readFileSync(join(dir, 'devices.json'), 'utf8');
    mkdirSync(join(root, 'device-door'));
    const canDo = join(root, 'device-door', 'can-do.json');
    writeFileSync(canDo, '{"guests":true}');
    if (process.platform !== 'win32') chmodSync(canDo, 0o644);
    const path = join(root, 'backup');
    await makeSpareBackup(dir, root, path, 'long-test-passphrase', 123456);
    const sealed = readFileSync(path, 'utf8');
    expect(sealed).not.toContain(JSON.parse(key).secretKey);
    expect(sealed).not.toContain(device.key);
    expect(sealed).not.toContain(JSON.parse(devices).devices[0].hash);
    await expect(decryptSecretBundle(sealed, 'wrong-test-passphrase')).rejects.toThrow('encrypted secret bundle could not be opened');
    const opened = await decryptSecretBundle(sealed, 'long-test-passphrase');
    const manifest = JSON.parse(opened.secrets['device-spare:manifest']!);
    expect(Buffer.from(manifest.key, 'base64').toString()).toBe(key);
    expect(Buffer.from(manifest.devices, 'base64').toString()).toBe(devices);
    expect(Buffer.from(manifest.canDo, 'base64').toString()).toBe('{"guests":true}');
    expect(manifest.createdAt).toBe(123456);
    const damaged = await encryptSecretBundle({ version: 1, secrets: { 'device-spare:manifest': JSON.stringify({ ...manifest, key: Buffer.from('{}').toString('base64') }) } }, 'long-test-passphrase');
    await expect(openSpareBackup(damaged, 'long-test-passphrase', 123456)).rejects.toThrow('The backup file is invalid.');
    await expect(openSpareBackup(sealed, 'wrong-test-passphrase', 123456)).rejects.toThrow('Incorrect passphrase or damaged backup file.');
    expect((await openSpareBackup(sealed, 'long-test-passphrase', 123456 + 7 * 86_400_000)).createdAt).toBe(123456);
    await expect(openSpareBackup(sealed, 'long-test-passphrase', 123457 + 7 * 86_400_000)).rejects.toThrow('The backup is older than seven days or has an invalid date.');
    expect(readFileSync(join(dir, 'devices.json'), 'utf8')).toBe(devices);
    await expect(makeSpareBackup(dir, root, path, 'long-test-passphrase')).rejects.toThrow();
    expect(readFileSync(path, 'utf8')).toBe(sealed);
    writeFileSync(join(dir, 'device-door-key.json'), '{}', { mode: 0o600 });
    await expect(makeSpareBackup(dir, root, join(root, 'damaged-backup'), 'long-test-passphrase', 123456)).rejects.toThrow('The backup file is invalid.');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('use restores the original device identity and network name without accepting a wrong word', async () => {
  const root = mkdtempSync(join(tmpdir(), 'device-spare-restore-'));
  try {
    const original = join(root, 'original');
    const spare = join(root, 'spare');
    const originalDoor = join(original, 'device-door');
    const spareDoor = join(spare, 'device-door');
    mkdirSync(original); mkdirSync(spare); mkdirSync(originalDoor); mkdirSync(spareDoor);
    await doorKeys(original);
    createDeviceList(original, () => 222222).add('Tablet', 'ipad', rightsFor('ipad'))!;
    await doorKeys(spare);
    createDeviceList(spare, () => 333333).add('Old tablet', 'ipad', rightsFor('ipad'))!;
    writeFileSync(join(originalDoor, 'device-door.json'), '{"network":"office-a"}', { mode: 0o600 });
    writeFileSync(join(spareDoor, 'device-door.json'), '{"network":"spare-b"}', { mode: 0o600 });
    const backup = join(root, 'device-spare.enc');
    await makeSpareBackup(original, original, backup, 'long-test-passphrase', 1_000_000);
    const oldSpareKey = readFileSync(join(spare, 'device-door-key.json'), 'utf8');
    await expect(useSpareBackup(spare, spare, readFileSync(backup, 'utf8'), 'wrong-test-passphrase', 1_000_000)).rejects.toThrow('Incorrect passphrase or damaged backup file.');
    expect(readFileSync(join(spare, 'device-door-key.json'), 'utf8')).toBe(oldSpareKey);
    await useSpareBackup(spare, spare, readFileSync(backup, 'utf8'), 'long-test-passphrase', 1_000_000);
    expect(readFileSync(join(spare, 'device-door-key.json'), 'utf8')).toBe(readFileSync(join(original, 'device-door-key.json'), 'utf8'));
    expect(readFileSync(join(spare, 'devices.json'), 'utf8')).toBe(readFileSync(join(original, 'devices.json'), 'utf8'));
    expect(readFileSync(join(spareDoor, 'device-door.json'), 'utf8')).toBe('{"network":"office-a"}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('restore refuses to open when the first computer still answers', async () => {
  const root = mkdtempSync(join(tmpdir(), 'device-spare-live-'));
  const first = join(root, 'first'), second = join(root, 'second');
  mkdirSync(first); mkdirSync(second);
  let door: ReturnType<typeof createDeviceDoor> | undefined;
  try {
    const keys = await doorKeys(first);
    const devices = createDeviceList(first, () => 1000);
    devices.add('Screen', 'ipad', rightsFor('ipad'));
    door = createDeviceDoor({ keys, devices, root: first, sources: {
      work: async () => [], asks: async () => [], start: async () => 'work', answer: async () => 'gone',
    } });
    const port = door.listen('127.0.0.1', 0);
    expect((await fetch(`http://127.0.0.1:${port}/device`)).status).toBe(404);
    const backup = join(root, 'backup.enc');
    await makeSpareBackup(first, first, backup, 'long-test-passphrase', 1000);
    await expect(useSpareBackup(second, second, readFileSync(backup, 'utf8'), 'long-test-passphrase', 1000))
      .rejects.toThrow('The first computer still answers.');
    expect(existsSync(join(second, 'device-door-key.json'))).toBe(false);
    expect(existsSync(join(second, 'devices.json'))).toBe(false);
    door.close();
    await useSpareBackup(second, second, readFileSync(backup, 'utf8'), 'long-test-passphrase', 1000);
    expect(existsSync(join(second, 'device-door-key.json'))).toBe(true);
    expect(existsSync(join(second, 'devices.json'))).toBe(true);
  } finally { door?.close(); rmSync(root, { recursive: true, force: true }); }
});

test('restored device keeps its key and invalid manifest dates are refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'device-spare-continuation-'));
  try {
    const first = join(root, 'first'); const second = join(root, 'second');
    mkdirSync(first); mkdirSync(second);
    await doorKeys(first);
    const device = createDeviceList(first, () => 1000).add('Screen', 'ipad', rightsFor('ipad'))!;
    const backup = join(root, 'backup.enc');
    await makeSpareBackup(first, first, backup, 'long-test-passphrase', 1000);
    const sealed = readFileSync(backup, 'utf8');
    await useSpareBackup(second, second, sealed, 'long-test-passphrase', 1000);
    expect(createDeviceList(second, () => 1000).byKey(device.id, device.key)?.name).toBe('Screen');
    await useSpareBackup(second, second, sealed, 'long-test-passphrase', 1000);
    expect(createDeviceList(second, () => 1000).list()).toHaveLength(1);
    const opened = await decryptSecretBundle(sealed, 'long-test-passphrase');
    const manifest = JSON.parse(opened.secrets['device-spare:manifest']!);
    for (const createdAt of ['1000', null, 1.5]) {
      const invalid = await encryptSecretBundle({ version: 1, secrets: { 'device-spare:manifest': JSON.stringify({ ...manifest, createdAt }) } }, 'long-test-passphrase');
      await expect(openSpareBackup(invalid, 'long-test-passphrase', 1000)).rejects.toThrow('The backup file is invalid.');
    }
    await expect(openSpareBackup(sealed, 'long-test-passphrase', 999)).rejects.toThrow('The backup is older than seven days or has an invalid date.');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
