import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync, openSync, fsyncSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { available as dpapiAvailable } from '../../../platform/dpapi.js';
import { dpapiBackupSnapshot, needsDpapiBackup, fileBackend, importSecretsFileRaw, setSecretFileSyncHooksForTest, writeSecretsFileRaw } from './file-backend.js';

if (process.env.ELANOUS_SECRETS_RACE_WORKER === '1') {
  setElanousConfigDir(process.env.ELANOUS_SECRETS_RACE_DIR!);
  process.stdout.write('READY\n');
  await new Response(Bun.stdin.stream()).text();
  await fileBackend.set(process.env.ELANOUS_SECRETS_RACE_KEY!, 'value');
} else {
const unavailableDpapi = {
  available: () => false,
  protect: () => { throw new Error('DPAPI unavailable'); },
  unprotect: () => { throw new Error('DPAPI unavailable'); },
};
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'secrets-file-')); setElanousConfigDir(dir); setSecretFileSyncHooksForTest({ platform: 'linux' }); });
afterEach(() => { setSecretFileSyncHooksForTest(null); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); });

test('corrupt or version-mismatched secrets never become an empty store on set or delete', async () => {
  const path = join(dir, 'secrets.json');
  for (const bytes of ['{not-json', JSON.stringify({ version: 99, secrets: { retained: 'value' } })]) {
    writeFileSync(path, bytes);
    await expect(fileBackend.set('new', 'value')).rejects.toThrow('cannot read secrets file');
    await expect(fileBackend.delete('retained')).rejects.toThrow('cannot read secrets file');
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    expect(readdirSync(dir)).toEqual(['secrets.json']);
  }
});

test('explicit raw write recovers corrupted or version-mismatched files while preserving the previous bytes', async () => {
  const path = join(dir, 'secrets.json');
  for (const bytes of ['{not-json', JSON.stringify({ version: 99, secrets: { old: 'value' } })]) {
    writeFileSync(path, bytes);
    writeSecretsFileRaw({ version: 1, secrets: { restored: 'value' } });
    expect(readFileSync(`${path}.bak`, 'utf8')).toBe(bytes);
    expect(JSON.parse(readFileSync(path, 'utf8')).secrets).toEqual({ restored: 'value' });
  }
});

test('set and delete retain other keys and keep one previous-file backup', async () => {
  const path = join(dir, 'secrets.json');
  const original = JSON.stringify({ version: 1, secrets: { retained: 'old' } });
  writeFileSync(path, original);
  await fileBackend.set('new', 'value');
  expect(JSON.parse(readFileSync(path, 'utf8')).secrets).toEqual({ retained: 'old', new: 'value' });
  expect(JSON.parse(readFileSync(`${path}.bak`, 'utf8'))).toEqual({ version: 1, secrets: { retained: 'old' } });
  const previous = readFileSync(path, 'utf8');
  expect(await fileBackend.delete('new')).toBe(true);
  expect(JSON.parse(readFileSync(`${path}.bak`, 'utf8'))).toEqual(JSON.parse(previous));
  expect(JSON.parse(readFileSync(path, 'utf8')).secrets).toEqual({ retained: 'old' });
  expect(readdirSync(dir).sort()).toEqual(['secrets.json', 'secrets.json.bak']);
});

test('backups retain legacy app values while excluding lifecycle-owned app values', async () => {
  const path = join(dir, 'secrets.json');
  writeFileSync(path, JSON.stringify({ version: 1, secrets: { 'app/legacy/OLD_KEY': 'old-value', ordinary: 'kept' } }));
  await fileBackend.set('new-shared', 'new-value');
  expect(JSON.parse(readFileSync(`${path}.bak`, 'utf8')).secrets).toEqual({ 'app/legacy/OLD_KEY': 'old-value', ordinary: 'kept' });
});

test('unreadable app ledger prevents making a secret-bearing backup', async () => {
  const path = join(dir, 'secrets.json');
  const original = JSON.stringify({ version: 1, secrets: { 'app/voice-note/API_KEY': 'ledger-owned-value' } });
  writeFileSync(path, original, { mode: 0o600 });
  writeFileSync(join(dir, 'app-secret-ledger.json'), '{invalid-ledger');
  await expect(fileBackend.set('shared', 'new-value')).rejects.toThrow();
  expect(readFileSync(path, 'utf8')).toBe(original);
  expect(existsSync(`${path}.bak`)).toBe(false);
});

test('batch import checks collisions under the file lock and pins overwrite confirmation to exact names', () => {
  writeSecretsFileRaw({ version: 1, secrets: { exa: 'fake-existing-value' } });
  expect(importSecretsFileRaw({ exa: 'fake-new-value', tavily: 'fake-tavily-value' }, false)).toEqual({
    imported: false, conflicts: ['exa'], changedSinceConfirmation: false,
  });
  expect(importSecretsFileRaw({ exa: 'fake-new-value', tavily: 'fake-tavily-value' }, true, [])).toEqual({
    imported: false, conflicts: ['exa'], changedSinceConfirmation: true,
  });
  expect(importSecretsFileRaw({ exa: 'fake-new-value', tavily: 'fake-tavily-value' }, true, ['exa'])).toEqual({
    imported: true, conflicts: ['exa'], changedSinceConfirmation: false,
  });
});

test('simultaneously released processes serialize writes to the same secrets file', async () => {
  const workers = Array.from({ length: 8 }, (_, i) => Bun.spawn(['bun', import.meta.path], {
    cwd: import.meta.dir,
    env: { ...process.env, ELANOUS_SECRETS_RACE_WORKER: '1', ELANOUS_SECRETS_RACE_DIR: dir,
      ELANOUS_SECRETS_RACE_KEY: `key${i}` },
    stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
  }));
  try {
    // All children must reach the barrier before any is allowed to write.
    const ready = await Promise.all(workers.map(async worker => {
      const reader = worker.stdout.getReader();
      const { value, done } = await reader.read();
      reader.releaseLock();
      return !done && new TextDecoder().decode(value) === 'READY\n';
    }));
    expect(ready).toEqual(workers.map(() => true));
    for (const worker of workers) worker.stdin.end();
    const exits = await Promise.all(workers.map(worker => worker.exited));
    const errors = await Promise.all(workers.map(worker => new Response(worker.stderr).text()));
    expect(exits).toEqual(workers.map(() => 0));
    if (process.platform === 'win32' && !dpapiAvailable()) {
      expect(errors.every(error => /^Windows DPAPI[^\r\n]+\r?\n$/.test(error))).toBe(true);
    } else {
      expect(errors.every(error => error === '')).toBe(true);
    }
    setSecretFileSyncHooksForTest(null);
    const keys = workers.map((_, i) => `key${i}`);
    expect((await fileBackend.list()).sort()).toEqual(keys);
    const matches = await Promise.all(keys.map(async key => await fileBackend.get(key) === 'value'));
    expect(matches).toEqual(keys.map(() => true));
  } finally {
    for (const worker of workers) worker.kill();
  }
}, 30_000);
test('member backup receipt tracks the uploaded DPAPI snapshot even if the vault changes during upload', async () => {
  expect(needsDpapiBackup()).toBe(false);
  setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: {
    available: () => true, protect: bytes => bytes.slice().reverse(), unprotect: bytes => bytes.slice().reverse(),
  } });
  await fileBackend.set('first', 'fixture');
  const snapshot = () => dpapiBackupSnapshot(() => true, () => { throw new Error('unexpected failure'); });
  const pending = snapshot();
  expect(needsDpapiBackup()).toBe(true);
  await fileBackend.set('second', 'fixture');
  pending!.confirm();
  expect(needsDpapiBackup()).toBe(true);
  snapshot()!.confirm();
  expect(needsDpapiBackup()).toBe(false);
});

test('partial DPAPI receipts keep the warning until every slot has been backed up', async () => {
  setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: {
    available: () => true, protect: bytes => bytes.slice().reverse(), unprotect: bytes => bytes.slice().reverse(),
  } });
  for (const id of ['first', 'second', 'excluded']) await fileBackend.set(id, 'fixture');
  const fail = () => { throw new Error('unexpected failure'); };
  const partial = dpapiBackupSnapshot(id => id !== 'excluded', fail)!;
  expect(Object.keys(partial.entries).sort()).toEqual(['first', 'second']);
  partial.confirm();
  expect(needsDpapiBackup()).toBe(true);
  dpapiBackupSnapshot(() => true, fail)!.confirm();
  expect(needsDpapiBackup()).toBe(false);
});

test('Windows encrypts legacy values in both files on the next write', async () => {
  const path = join(dir, 'secrets.json');
  const legacy = 'dpapi:v1:legacy-fixture-value';
  writeFileSync(path, JSON.stringify({ version: 1, secrets: { retained: legacy } }));
  setSecretFileSyncHooksForTest({
    platform: 'win32',
    dpapi: {
      available: () => true,
      protect: bytes => Uint8Array.from(bytes, byte => byte ^ 0xff),
      unprotect: bytes => Uint8Array.from(bytes, byte => byte ^ 0xff),
    },
  });
  expect(await fileBackend.get('retained') === legacy).toBe(true);
  await fileBackend.set('new', 'new-fixture-value');
  for (const file of [path, `${path}.bak`]) {
    const disk = readFileSync(file, 'utf8');
    expect(disk.includes(legacy)).toBe(false);
    const envelope = (JSON.parse(disk) as { secrets: Record<string, string> }).secrets.retained!;
    const prefix = 'dpapi:v1:';
    const encoded = envelope.slice(prefix.length);
    expect(envelope.startsWith(prefix)).toBe(true);
    expect(encoded.length > 0 && Buffer.from(encoded, 'base64').toString('base64') === encoded).toBe(true);
  }
  expect(await fileBackend.get('retained') === legacy).toBe(true);
});

test('Windows EPERM model uses writable descriptors through actual backend write and backup', async () => {
  const opened = new Map<number, string>();
  const synced: string[] = [];
  setSecretFileSyncHooksForTest({
    platform: 'win32',
    dpapi: unavailableDpapi,
    warn: () => {},
    openFile: (path, flags) => { const fd = openSync(path, flags); opened.set(fd, flags); return fd; },
    sync: (fd) => {
      const flags = opened.get(fd);
      if (flags === 'r') throw Object.assign(new Error('Windows read-only fsync'), { code: 'EPERM' });
      synced.push(flags ?? 'directory');
      fsyncSync(fd);
    },
  });
  await fileBackend.set('first', 'one');
  await fileBackend.set('second', 'two');
  expect(synced).toEqual(['r+', 'r+', 'r+']);
  expect(JSON.parse(readFileSync(join(dir, 'secrets.json'), 'utf8')).secrets).toEqual({ first: 'one', second: 'two' });
  expect(JSON.parse(readFileSync(join(dir, 'secrets.json.bak'), 'utf8')).secrets).toEqual({ first: 'one' });
  expect(readdirSync(dir).sort()).toEqual(['secrets.json', 'secrets.json.bak']);
});

test('backend fsync error leaves the previous secret and backup intact', async () => {
  await fileBackend.set('first', 'one');
  await fileBackend.set('second', 'two');
  const path = join(dir, 'secrets.json');
  const before = readFileSync(path, 'utf8');
  const backup = readFileSync(`${path}.bak`, 'utf8');
  for (const code of ['EPERM', 'EACCES']) {
    setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: unavailableDpapi, warn: () => {}, sync: () => { throw Object.assign(new Error(code), { code }); } });
    await expect(fileBackend.set('third', 'three')).rejects.toThrow(code);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(readFileSync(`${path}.bak`, 'utf8')).toBe(backup);
    expect(readdirSync(dir).sort()).toEqual(['secrets.json', 'secrets.json.bak']);
  }
});

for (const platform of ['darwin', 'linux'] as const) {
  test(`${platform} retains JSON format, mode and directory fsync`, async () => {
    let calls = 0;
    setSecretFileSyncHooksForTest({ platform, sync: fd => { calls++; fsyncSync(fd); } });
    await fileBackend.set('first', 'one');
    await fileBackend.set('second', 'two');
    expect(calls).toBe(5);
    const path = join(dir, 'secrets.json');
    expect(readFileSync(path, 'utf8') === JSON.stringify({ version: 1, secrets: { first: 'one', second: 'two' } }, null, 2)).toBe(true);
    expect(readFileSync(`${path}.bak`, 'utf8') === JSON.stringify({ version: 1, secrets: { first: 'one' } }, null, 2)).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(`${path}.bak`).mode & 0o777).toBe(0o600);
    }
  });
}
}
