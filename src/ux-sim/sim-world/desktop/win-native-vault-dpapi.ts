import assert from 'node:assert/strict';
import { mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createFileBackend, setSecretFileSyncHooksForTest, writeSecretsFileRaw } from '../../../nexus/config/secrets/file-backend.js';
import { createDpapi, type Dpapi } from '../../../platform/dpapi.js';
import type { SimWorldScenario } from '../types.js';

const FIRST = 'vault-fixture-첫째';
const SECOND = 'vault-fixture-둘째';
const OWNER = 0x9a;
const OTHER_USER = 0x37;

// Model only the OS boundary. The real backend controls every disk read and write.
function userDpapi(user: number): Dpapi {
  return {
    available: () => true,
    protect: bytes => Uint8Array.of(user, ...bytes.map(byte => byte ^ user)),
    unprotect: bytes => {
      if (bytes[0] !== user) throw new Error('DPAPI profile does not own this blob');
      return bytes.slice(1).map(byte => byte ^ user);
    },
  };
}

async function withVault(root: string, run: (path: string) => Promise<void>): Promise<void> {
  const previousSource = getElanousConfigDirOverrideSource();
  const previousRoot = previousSource ? getElanousConfigDir() : undefined;
  const dir = join(root, 'vault');
  mkdirSync(dir, { recursive: true });
  setElanousConfigDir(dir);
  try {
    await run(join(dir, 'secrets.json'));
  } finally {
    setSecretFileSyncHooksForTest(null);
    if (previousRoot) setElanousConfigDir(previousRoot, previousSource);
    else resetElanousConfigDir();
  }
}

function assertProtected(path: string): void {
  const disk = readFileSync(path);
  assert.ok(!disk.includes(FIRST) && !disk.includes(SECOND), 'vault bytes contain plaintext');
  assert.ok(disk.includes('dpapi:v1:'), 'vault bytes are missing the DPAPI envelope');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-VAULT-DPAPI',
    title: 'Windows file vault protects the primary, backup and temporary files and reopens under the same profile',
    async run(ctx) {
      await withVault(ctx.universeRoot, async path => {
        const temporaryFiles: string[] = [];
        setSecretFileSyncHooksForTest({
          platform: 'win32',
          dpapi: userDpapi(OWNER),
          openFile(file, flags) {
            assertProtected(file);
            temporaryFiles.push(file.endsWith('.bak.tmp') ? 'backup' : 'primary');
            return openSync(file, flags);
          },
        });
        const backend = createFileBackend();
        await backend.set('first', FIRST);
        await backend.set('second', SECOND);
        assert.deepEqual(temporaryFiles, ['primary', 'primary', 'backup']);
        assertProtected(path);
        assertProtected(`${path}.bak`);

        setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: userDpapi(OWNER) });
        const reopened = createFileBackend();
        assert.deepEqual(await reopened.list(), ['first', 'second']);
        assert.ok(await reopened.get('first') === FIRST && await reopened.get('second') === SECOND, 'reopened values differ');
        ctx.recorder.event('vault.dpapi.reopened', { primaryProtected: true, backupProtected: true, temporaryFiles: temporaryFiles.length, valuesMatch: true });
      });
      return { ok: true };
    },
  },
  {
    id: 'WIN-NATIVE-VAULT-DPAPI-EDGES',
    title: 'Windows vault migrates legacy data, rejects inaccessible protected files, and recovers damaged legacy files',
    async run(ctx) {
      await withVault(ctx.universeRoot, async path => {
        writeFileSync(path, JSON.stringify({ version: 1, secrets: { first: FIRST } }));
        setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: userDpapi(OWNER) });
        const backend = createFileBackend();
        assert.ok(await backend.get('first') === FIRST, 'legacy value is unreadable');
        await backend.set('second', SECOND);
        assertProtected(path);
        assertProtected(`${path}.bak`);
        assert.ok(await backend.get('first') === FIRST && await backend.get('second') === SECOND, 'migration changed values');

        const original = readFileSync(path);
        const originalBackup = readFileSync(`${path}.bak`);
        setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: userDpapi(OTHER_USER) });
        const profileError = (error: unknown) => error instanceof Error && error.message.includes('DPAPI')
          && error.cause instanceof Error && error.cause.message.includes('profile does not own');
        await assert.rejects(backend.get('first'), profileError);
        await assert.rejects(backend.list(), profileError);
        await assert.rejects(backend.set('first', SECOND), profileError);
        assert.throws(() => writeSecretsFileRaw({ version: 1, secrets: { first: SECOND } }), profileError);
        assert.ok(readFileSync(path).equals(original) && readFileSync(`${path}.bak`).equals(originalBackup), 'foreign-profile operation mutated the vault');

        setSecretFileSyncHooksForTest({
          platform: 'win32',
          dpapi: createDpapi('win32', () => { throw new Error('crypt32 load failed'); }),
        });
        const unavailableError = (error: unknown) => error instanceof Error
          && !/[\r\n]/.test(error.message)
          && /Windows DPAPI(?: is unavailable|를 사용할 수 없어)/.test(error.message);
        await assert.rejects(backend.list(), unavailableError);
        await assert.rejects(backend.set('first', SECOND), unavailableError);
        assert.throws(() => writeSecretsFileRaw({ version: 1, secrets: { first: SECOND } }), unavailableError);
        assert.ok(readFileSync(path).equals(original) && readFileSync(`${path}.bak`).equals(originalBackup), 'adapter load failure mutated the vault');
        ctx.recorder.event('vault.dpapi.load-failed', { filesUnchanged: true, userError: true });
      });
      await withVault(join(ctx.universeRoot, 'fallback'), async path => {
        const warnings: string[] = [];
        const unexpectedOperation = () => { throw new Error('unavailable DPAPI operation called'); };
        setSecretFileSyncHooksForTest({
          platform: 'win32',
          dpapi: { available: () => false, protect: unexpectedOperation, unprotect: unexpectedOperation },
          warn: message => warnings.push(message),
        });
        const backend = createFileBackend();
        await backend.set('first', FIRST);
        await backend.set('second', SECOND);
        assert.ok(readFileSync(path).includes(FIRST) && readFileSync(`${path}.bak`).includes(FIRST), 'fallback changed the plaintext format');
        assert.ok(await backend.get('first') === FIRST, 'fallback cannot read the stored value');
        assert.equal(warnings.length, 1);
        assert.match(warnings[0]!, /^Windows DPAPI[^\n]+$/);
        ctx.recorder.event('vault.dpapi.edges', { migrated: true, otherProfileRejected: true, filesUnchanged: true, warnings: warnings.length });
      });
      for (const [row, damaged] of [
        ['corruptJson', Buffer.from('{not-json')],
        ['wrongVersion', Buffer.from(JSON.stringify({ version: 99, secrets: { first: FIRST } }))],
      ] as const) {
        await withVault(join(ctx.universeRoot, row), async path => {
          const dpapi = userDpapi(OWNER);
          setSecretFileSyncHooksForTest({ platform: 'win32', dpapi });
          writeFileSync(path, damaged);
          writeSecretsFileRaw({ version: 1, secrets: { first: SECOND } });
          assertProtected(path);
          assertProtected(`${path}.bak`);
          const { recovery } = JSON.parse(readFileSync(`${path}.bak`, 'utf8')) as { recovery?: string };
          assert.ok(typeof recovery === 'string' && recovery.startsWith('dpapi:v1:'), 'recovery backup is missing the raw-byte envelope');
          const recovered = dpapi.unprotect(Buffer.from(recovery.slice('dpapi:v1:'.length), 'base64'));
          assert.ok(damaged.equals(recovered), 'recovery backup changed the damaged bytes');
          assert.ok(await createFileBackend().get('first') === SECOND, 'replacement value differs');
          ctx.recorder.event('vault.dpapi.recovered', { row, bytesMatch: true, replacementProtected: true });
        });
      }
      return { ok: true };
    },
  },
];
