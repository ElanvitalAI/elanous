import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import type { SimWorldScenario } from '../types.js';

// Only the disposable Bun child changes builtins. Install the fault before loading the writers.
function installFault(fs: typeof import('node:fs'), platform: NodeJS.Platform, fault: string) {
  const { O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  let windowsMode = platform === 'win32';
  if (windowsMode) {
    Object.assign(fs.constants, { O_NOFOLLOW: undefined, O_NONBLOCK: undefined });
    for (const name of ['lstatSync', 'fstatSync'] as const) {
      const stat = fs[name];
      Object.assign(fs, { [name]: (...args: unknown[]) => {
        const result = Reflect.apply(stat, fs, args);
        if (windowsMode && result?.isFile() && typeof result.mode === 'number') result.mode = (result.mode & ~0o777) | 0o666;
        return result;
      } });
    }
  }
  const open = fs.openSync;
  const modes = new Map<number, string | number>();
  fs.openSync = (path, flags, mode) => {
    const fd = open(path, flags, mode);
    modes.set(fd, flags);
    return fd;
  };
  const sync = fs.fsyncSync;
  let files = 0, directories = 0;
  fs.fsyncSync = fd => {
    if (fs.fstatSync(fd).isDirectory()) directories++;
    else {
      files++;
      const flags = modes.get(fd);
      const readOnly = typeof flags === 'number'
        ? !(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR)) : flags === 'r';
      if (fault !== 'file' && !(fault === 'readonly+directory' && readOnly)) return sync(fd);
    }
    throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
  };
  return {
    get files() { return files; },
    get directories() { return directories; },
    restoreModes() { windowsMode = false; return { O_NOFOLLOW, O_NONBLOCK }; },
  };
}

async function probe(platform: NodeJS.Platform, fault: string) {
  const fs: typeof import('node:fs') = require('node:fs');
  const configDir = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'relay-sync-')));
  const { setElanousConfigDir } = require('../../../elanous-config-dir.ts') as typeof import('../../../elanous-config-dir.js');
  delete process.env.ELANOUS_CONFIG_DIR; // The child owns a separate root from the SimKit parent.
  setElanousConfigDir(configDir);
  const native = process.platform === 'win32';
  const seam = native ? undefined : installFault(fs, platform, fault);
  const fileFault = fault === 'file';
  const { connectMemberRelay } = require('../../../cli/member-connect-relay.ts') as typeof import('../../../cli/member-connect-relay.js');
  const { recordCredentialMirror, readCredentialOwner } = require('../../../nexus/config/secrets/cred-owner.ts') as typeof import('../../../nexus/config/secrets/cred-owner.js');
  const { modifyVaultMeta, readVaultMeta } = require('../../../nexus/config/secrets/vault/meta.ts') as typeof import('../../../nexus/config/secrets/vault/meta.js');
  const app = require('../../../nexus/config/secrets/app-secret-ledger.ts') as typeof import('../../../nexus/config/secrets/app-secret-ledger.js');
  if (seam) Object.defineProperty(process, 'platform', { value: platform });
  const key = 'emk_' + randomUUID().replaceAll('-', '');
  const id = randomUUID();
  const methods: string[] = [];
  let origin = '';
  const fetchImpl = (async (url, init) => {
    methods.push(init?.method ?? '');
    origin = new URL(String(url)).origin;
    return Response.json({ key, id }, { status: 201 });
  }) as typeof fetch;
  try {
    if (seam && platform !== 'win32' && fault === 'readonly+directory') {
      const path = join(configDir, 'owners.json');
      assert.throws(() => recordCredentialMirror({ slot: 'cred:codex-login', ownerHost: randomUUID(), mirrorHost: randomUUID() }, path), { code: 'EPERM' });
      assert.equal(seam.files, 1);
      assert.equal(seam.directories, 0);
      assert.ok(!fs.existsSync(path));
      return;
    }
    const attempt = connectMemberRelay({ configDir, sessionToken: randomUUID(), fetchImpl });
    if (seam && (platform !== 'win32' || fileFault)) {
      await assert.rejects(attempt, /^Error: 회원 릴레이 키를 안전하게 연결하지 못했습니다\.$/);
      assert.deepEqual(methods, ['POST', 'DELETE']);
      assert.equal(seam.directories, fileFault ? 0 : 1);
      assert.equal(seam.files, 1);
      assert.deepEqual(fs.readdirSync(configDir), []);
      return;
    }
    await attempt;
    assert.deepEqual(methods, ['POST']);
    const { nexus: { relay } } = JSON.parse(fs.readFileSync(join(configDir, 'config.json'), 'utf8'));
    assert.ok(relay.memberNexusUrl === origin && origin.startsWith('https://'));
    assert.ok(fs.readFileSync(relay.memberKeyFile, 'utf8').trim() === key);
    assert.ok(JSON.parse(fs.readFileSync(relay.memberKeyFile + '.binding.json', 'utf8')).keyId === id);
    const ledger = join(configDir, 'owners.json');
    const slot = 'cred:codex-login';
    const ownerHost = randomUUID();
    recordCredentialMirror({ slot, ownerHost, mirrorHost: randomUUID() }, ledger);
    assert.equal(readCredentialOwner(slot, ledger)?.ownerHost, ownerHost);
    const now = new Date().toISOString();
    modifyVaultMeta(configDir, slot, () => ({ next: { id: slot, kind: 'static', provider: 'codex',
      ownerHost, allowedHosts: [], generation: 1, createdAt: now, updatedAt: now }, result: true }));
    assert.equal(readVaultMeta(configDir).items[0]?.id, slot);
    const event = app.beginAppSecretEvent(app.createAppSecretEvent('issued', 'voice-note', 'KEY', 'file'));
    app.syncAppSecretLedgerDurability();
    const journal = join(configDir, 'app-secret-ledger.json');
    const pending = fs.readFileSync(journal, 'utf8');
    const interrupted = new Error('after rename');
    assert.throws(() => app.finishAppSecretEvent(event.id, 'committed', undefined, () => { throw interrupted; }),
      error => error === interrupted);
    assert.ok(fs.readFileSync(journal, 'utf8') === pending);
    app.finishAppSecretEvent(event.id, 'committed');
    assert.equal(JSON.parse(fs.readFileSync(journal, 'utf8')).events[0].state, 'committed');
    if (seam) {
      assert.equal(seam.files, 9);
      assert.equal(seam.directories, 0);
    }
    for (const name of fs.readdirSync(configDir)) {
      const path = join(configDir, name);
      if (path !== relay.memberKeyFile) assert.ok(!fs.readFileSync(path, 'utf8').includes(key));
    }
    const { readRelayMemberKeyId } = require('../../../relay/member-key-binding.ts') as typeof import('../../../relay/member-key-binding.js');
    assert.equal(readRelayMemberKeyId(configDir), id);
    const binding = relay.memberKeyFile + '.binding.json';
    const outside = fs.mkdtempSync(join(configDir, 'other-'));
    assert.equal(readRelayMemberKeyId(configDir, { profile: outside, configDir: outside }), undefined);
    if (!seam) return;
    assert.equal(fs.lstatSync(binding).mode & 0o777, 0o666);
    fs.renameSync(binding, binding + '.original');
    fs.symlinkSync(binding + '.original', binding);
    assert.equal(readRelayMemberKeyId(configDir), undefined);
    fs.unlinkSync(binding);
    fs.renameSync(binding + '.original', binding);

    const { O_NOFOLLOW, O_NONBLOCK } = seam.restoreModes();
    const posix = { platform: 'linux' as const, constants: { O_RDONLY: fs.constants.O_RDONLY, O_NOFOLLOW, O_NONBLOCK } };
    assert.equal(readRelayMemberKeyId(configDir, posix), id);
    fs.chmodSync(binding, 0o644);
    assert.equal(readRelayMemberKeyId(configDir, posix), undefined);
  } finally { fs.rmSync(configDir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  await probe(process.argv[2] as NodeJS.Platform, process.argv[3]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-CRED-DIR-FSYNC',
  title: 'Relay, owner, vault and app ledger writes under read-only flush and directory EPERM',
  async run(ctx) {
    const probes = process.platform === 'win32' ? [['win32', 'native']] : [
      ['win32', 'readonly+directory'], ['linux', 'readonly+directory'], ['linux', 'directory'], ['win32', 'file'],
    ];
    for (const [platform, fault] of probes) {
      const child = spawnSync(process.execPath, [import.meta.path, platform, fault], { encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr.includes('error: 회원 릴레이 키를 안전하게 연결하지 못했습니다.')
        ? '회원 릴레이 키를 안전하게 연결하지 못했습니다.' : `${platform} ${fault} probe failed`);
      assert.equal(child.stdout.length + child.stderr.length, 0);
      ctx.recorder.event('credential.sync', { platform, fault });
    }
    return { ok: true };
  },
}];
