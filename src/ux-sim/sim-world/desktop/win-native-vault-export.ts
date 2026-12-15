import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { doctorWinNativeCaps } from '../../../cli/doctor-win-native-caps.js';
import { registerSecretBackupCommands } from '../../../cli/secret-backup-cli.js';
import { pushSecretBackup, restoreSecretBackup } from '../../../cli/secret-backup-service.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createFileBackend, setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import { currentBackendId, useBackend } from '../../../nexus/config/secrets/index.js';
import { createBackupRecoveryKeyPair } from '../../../nexus/members/cloud-backup-e2e.js';
import type { Dpapi } from '../../../platform/dpapi.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

// Only the owning Windows profile can resolve an opaque blob.
function profile(): Dpapi {
  const blobs = new Map<string, Uint8Array>();
  return {
    available: () => true,
    protect(bytes) {
      const key = randomUUID();
      blobs.set(key, bytes.slice());
      return Buffer.from(key);
    },
    unprotect(bytes) {
      const value = blobs.get(Buffer.from(bytes).toString());
      if (!value) throw new Error('foreign profile');
      return value.slice();
    },
  };
}

async function exercise(ctx: SimWorldScenarioContext, edges: boolean) {
  const source = getElanousConfigDirOverrideSource();
  const previous = source && getElanousConfigDir();
  const backendId = currentBackendId();
  const root = ctx.universeRoot;
  const a = profile(), b = profile();
  const lines: string[] = [];
  const select = (dir: string, dpapi: Dpapi) => {
    const path = join(root, dir);
    mkdirSync(path, { recursive: true });
    setElanousConfigDir(path);
    setSecretFileSyncHooksForTest({ platform: 'win32', dpapi, warn: line => lines.push(line) });
    return join(path, 'secrets.json');
  };
  const values = new Map(['EXA_API_KEY', 'OPENAI_API_KEY', edges ? 'cred:local-only' : 'TAVILY_API_KEY'].map(id => [id, randomUUID()]));
  const safe = (text: string) => assert.ok([...values.values()].every(value => !text.includes(value)), 'secret exposed');
  let remote = '';
  const deps = {
    fetch: (async (_url: unknown, init?: RequestInit) => {
      if (init?.body) {
        remote = String(init.body);
        safe(remote);
        const { id, generation, sha256 } = JSON.parse(remote);
        return Response.json({ id, generation, sha256 });
      }
      return remote ? Response.json({ backup: JSON.parse(remote) }) : Response.json({}, { status: 404 });
    }) as typeof fetch,
    output: { log: (line: string) => lines.push(line), error: (line: string) => lines.push(line) },
  };
  const doctor = (lang: string) => doctorWinNativeCaps({ platform: 'win32',
    env: { ...process.env, NODE_ENV: 'test', ELANOUS_LANG: lang, ELANOUS_WINDOWS_LIMITED_REASONS: 'native' } });
  try {
    useBackend('file');
    const pathA = select('A', a);
    const options = { baseUrl: 'https://nexus.invalid', sessionFile: join(root, 'session'), identityFile: join(root, 'identity') };
    writeFileSync(options.sessionFile, randomUUID(), { mode: 0o600 });
    const backend = createFileBackend();
    for (const [id, value] of values) await backend.set(id, value);
    safe(readFileSync(pathA, 'utf8'));
    const before = doctor('ko');
    await pushSecretBackup(options, deps);
    assert.ok(remote && !remote.includes('dpapi:v1:'));
    const backedUp = doctor('en');
    assert.ok(backedUp?.rows?.some(row => row.id === 'vault'));
    assert.equal(backedUp?.rows?.some(row => row.id === 'vault-backup'), edges, 'partial backup must keep doctor warning');
    safe(JSON.stringify(backedUp));
    const pathB = select('B', b);
    if (!edges) {
      const result = await restoreSecretBackup(options, deps);
      assert.equal(result.count, 3);
      const disk = readFileSync(pathB, 'utf8');
      safe(disk);
      const reopened = createFileBackend();
      const names = (await reopened.list()).sort();
      assert.deepEqual(names, ['EXA_API_KEY', 'OPENAI_API_KEY', 'TAVILY_API_KEY']);
      for (const [id, value] of values) {
        const envelope = JSON.parse(disk).secrets[id];
        assert.ok(envelope.startsWith('dpapi:v1:'));
        const blob = Buffer.from(envelope.slice('dpapi:v1:'.length), 'base64');
        assert.throws(() => a.unprotect(blob), /foreign profile/);
        assert.ok(hash((await reopened.get(id)) ?? '') === hash(value), 'digest mismatch');
      }
      ctx.recorder.event('vault.export.restored', { names, count: result.count, hashesMatch: true, profile: 'B' });
    } else {
      const wrong = await createBackupRecoveryKeyPair();
      const identity = JSON.parse(readFileSync(options.identityFile, 'utf8'));
      const identityFile = join(root, 'wrong');
      writeFileSync(identityFile, JSON.stringify({ ...identity, recoverySecretKey: Buffer.from(wrong.secretKey).toString('base64') }), { mode: 0o600 });
      await assert.rejects(restoreSecretBackup({ ...options, identityFile }, deps), /BACKUP_RECOVERY_DENIED/);
      assert.ok(!existsSync(pathB) && !existsSync(pathB + '.bak'));
      const restored = await restoreSecretBackup(options, deps);
      assert.equal(restored.count, 2);
      const reopened = createFileBackend();
      const names = (await reopened.list()).sort();
      assert.deepEqual(names, ['EXA_API_KEY', 'OPENAI_API_KEY']);
      for (const id of names) assert.ok(hash((await reopened.get(id)) ?? '') === hash(values.get(id)!), 'digest mismatch');
      select('A', a);
      const damaged = JSON.parse(readFileSync(pathA, 'utf8'));
      damaged.secrets.OPENAI_API_KEY = 'dpapi:v1:' + Buffer.from(b.protect(Buffer.from(randomUUID()))).toString('base64');
      writeFileSync(pathA, JSON.stringify(damaged));
      const original = remote;
      let exitCode: number | undefined;
      const program = new Command();
      registerSecretBackupCommands(program, { ...deps, setExitCode: code => { exitCode = code; } });
      await program.parseAsync(['backup', 'push', '--url', options.baseUrl, '--session-file', options.sessionFile,
        '--identity-file', options.identityFile], { from: 'user' });
      safe(JSON.stringify([lines, before, doctor('en')]));
      assert.equal(exitCode, 1);
      assert.ok(remote === original, 'incomplete upload replaced prior backup');
      const failed = lines.filter(line => line.includes('BACKUP_DPAPI_DECRYPT_FAILED'));
      assert.equal(failed.length, 1);
      assert.ok(failed[0] === 'BACKUP_DPAPI_DECRYPT_FAILED\tOPENAI_API_KEY');
      assert.ok(!/EXA_API_KEY|cred:local-only/.test(lines.join('')));
      const vault = before?.rows?.findIndex(row => row.id === 'vault') ?? -1;
      assert.ok(vault >= 0 && before?.rows?.[vault + 1]?.id === 'vault-backup');
      assert.ok(before?.line.includes('금고 백업 없음') && before.line.includes('secret backup push'));
      assert.ok(doctor('en')?.rows?.some(row => row.id === 'vault-backup' && row.evidence.includes('No vault backup')));
      ctx.recorder.event('vault.export.edges', { wrongKeyWrites: 0, restored: names, partialWarning: true, wrongKeyRejected: true, failed: ['OPENAI_API_KEY'], warning: true });
    }
    safe(lines.join('\n'));
    return { ok: true } as const;
  } finally {
    setSecretFileSyncHooksForTest(null);
    useBackend(backendId);
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WIN-NATIVE-VAULT-EXPORT', title: 'Reopen member backup under a new Windows profile', run: ctx => exercise(ctx, false) },
  { id: 'WIN-NATIVE-VAULT-EXPORT-EDGES', title: 'Reject wrong recovery key and identify damaged DPAPI entry', run: ctx => exercise(ctx, true) },
];
