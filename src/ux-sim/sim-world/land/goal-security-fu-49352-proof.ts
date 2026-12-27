// SECURITY-FU-49352 review: the check score was a path hit on PR #49352 (commit 85ded90f91), not a reported exploit.
// #49352 added CurrentUser DPAPI protect/unprotect via stdin in createNodeDpapi and protectedSiteVault in file-backend.ts.
// Close the scored change without a product fix: createNodeDpapi keeps secrets off command-line args and redacts process errors,
// protectedSiteVault refuses unavailable DPAPI, non-site ids, unprotected/corrupt vaults, and concurrent vault changes while
// keeping both primary and backup files encrypted; unrelated shared file-backend secrets keep their existing behavior.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { secretsPath } from '../../../nexus/config/paths.js';
import { DPAPI_FORMAT, SecretFileProtectionError } from '../../../nexus/config/secrets/dpapi-envelope.js';
import { createFileBackend, protectedSiteVault, setSecretFileSyncHooksForTest } from '../../../nexus/config/secrets/file-backend.js';
import { createNodeDpapi, type WritableDpapi } from '../../../platform/dpapi-node.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SECURITY-FU-49352-PROOF',
    title: 'Review #49352 secret-class DPAPI site vault path without leaking secrets',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'security-fu-49352-home');
      const prevDir = getElanousConfigDirOverride();
      const prevSource = getElanousConfigDirOverrideSource();
      const clearValue = 'synthetic-secret-49352-password';
      const tokenValue = 'synthetic-secret-49352-token';
      const sharedValue = 'synthetic-shared-49352-value';
      const sitePasswordId = 'site:example.invalid:password';
      const siteTokenId = 'site:example.invalid:token';
      const sharedId = 'shared:security-fu-49352';

      const reverse = (bytes: Uint8Array) => Buffer.from(bytes).reverse();
      const syncDpapi = { available: () => true, protect: reverse, unprotect: reverse };
      const asyncDpapi: WritableDpapi = {
        available: () => true,
        async protect(bytes) { return reverse(bytes); },
        async unprotect(bytes) { return reverse(bytes); },
      };

      const fail = (name: string, detail: string) => {
        ctx.recorder.event('security-fu-49352.check', { name, ok: false, detail });
        return simWorldFailure(name, `${name}: ${detail}`);
      };

      try {
        mkdirSync(home, { recursive: true });
        setElanousConfigDir(home);
        setSecretFileSyncHooksForTest({ platform: 'win32', dpapi: syncDpapi });

        // 1. createNodeDpapi: CurrentUser, stdin-only secret, redacted error
        let sawCurrentUserProtect = false;
        let leakedOnArgv = false;
        const nodeDpapi = createNodeDpapi(5000, 'win32', 'C:\\Windows', (_file, args, _opts, cb) => {
          const joined = args.join(' ');
          if (joined.includes(clearValue) || joined.includes(Buffer.from(clearValue).toString('base64'))) {
            leakedOnArgv = true;
          }
          if (args.at(-1)?.includes("::Protect($inputBytes, $null, 'CurrentUser')")) {
            sawCurrentUserProtect = true;
          }
          return {
            stdin: new Writable({
              write(chunk, _enc, done) {
                cb(null, Buffer.from(reverse(Buffer.from(chunk.toString(), 'base64'))).toString('base64'));
                done();
              },
            }),
          };
        });
        const protectedBytes = await nodeDpapi.protect(Buffer.from(clearValue));
        if (!sawCurrentUserProtect || leakedOnArgv || !Buffer.from(reverse(Buffer.from(clearValue))).equals(Buffer.from(protectedBytes))) {
          return fail('dpapi-node protect', `currentUser=${sawCurrentUserProtect} leaked=${leakedOnArgv}`);
        }

        const failingDpapi = createNodeDpapi(5000, 'win32', 'C:\\Windows', (_file, _args, _opts, cb) => ({
          stdin: new Writable({
            write(_chunk, _enc, done) {
              cb(new Error(`stdout=${clearValue}`), clearValue);
              done();
            },
          }),
        }));
        let dpapiErr = '';
        try {
          await failingDpapi.unprotect(Buffer.from('cipher'));
        } catch (err) {
          dpapiErr = err instanceof Error ? err.message : String(err);
        }
        if (dpapiErr !== 'Windows DPAPI process failed' || dpapiErr.includes(clearValue)) {
          return fail('dpapi-node error redaction', `err=${dpapiErr}`);
        }
        ctx.recorder.event('security-fu-49352.check', { name: 'dpapi-node', ok: true });

        // 2. protectedSiteVault: encrypts primary + backup, reads back, never writes plaintext
        const vault = protectedSiteVault(asyncDpapi);
        await vault.setSecretAsync(sitePasswordId, clearValue);
        await vault.setSecretAsync(siteTokenId, tokenValue);
        const path = secretsPath();
        const primaryRaw = readFileSync(path, 'utf8');
        const backupRaw = readFileSync(`${path}.bak`, 'utf8');
        if (primaryRaw.includes(clearValue) || primaryRaw.includes(tokenValue) ||
            backupRaw.includes(clearValue) || backupRaw.includes(tokenValue)) {
          return fail('encrypted primary and backup', 'plaintext found in secrets file or backup');
        }
        if (JSON.parse(primaryRaw).protection !== DPAPI_FORMAT || JSON.parse(backupRaw).protection !== DPAPI_FORMAT) {
          return fail('dpapi protection header', 'missing dpapi:v1 protection');
        }
        const readBackPassword = await vault.getSecretAsync(sitePasswordId);
        const readBackToken = await vault.getSecretAsync(siteTokenId);
        if (readBackPassword !== clearValue || readBackToken !== tokenValue) {
          return fail('site vault round-trip', 'decrypted value mismatch');
        }
        ctx.recorder.event('security-fu-49352.check', { name: 'site-vault-roundtrip', ok: true });

        // 3. Refuses non-site handles and unavailable DPAPI
        let nonSiteRejected = false;
        try {
          await vault.setSecretAsync('app:not-a-site', clearValue);
        } catch (err) {
          nonSiteRejected = err instanceof Error && err.message === 'Expected a site handle';
        }
        if (!nonSiteRejected) return fail('non-site id rejected', 'accepted non-site handle');

        let unavailableRejected = false;
        try {
          protectedSiteVault({ ...asyncDpapi, available: () => false });
        } catch (err) {
          unavailableRejected = err instanceof SecretFileProtectionError;
        }
        if (!unavailableRejected) return fail('unavailable dpapi rejected', 'accepted unavailable dpapi');

        // 4. Refuses concurrent vault mutation during async protect
        let concurrentRejected = false;
        const mutatedRaw = JSON.stringify({ ...JSON.parse(primaryRaw), syncGeneration: 99 }, null, 2);
        const racingVault = protectedSiteVault({
          ...asyncDpapi,
          async protect(bytes) {
            writeFileSync(path, mutatedRaw);
            return reverse(bytes);
          },
        });
        try {
          await racingVault.setSecretAsync(siteTokenId, 'concurrent-new-value');
        } catch (err) {
          concurrentRejected = err instanceof Error && err.message === 'Vault changed during capture';
        }
        if (!concurrentRejected || readFileSync(path, 'utf8') !== mutatedRaw) {
          return fail('concurrent vault mutation rejected', 'racing write was not rejected or mutated file');
        }
        writeFileSync(path, primaryRaw);

        // 5. Refuses unprotected (plaintext/downgraded) vault file
        const savedRaw = readFileSync(path, 'utf8');
        writeFileSync(path, JSON.stringify({ version: 1, secrets: {} }));
        let downgradeRejected = false;
        try {
          await vault.setSecretAsync(sitePasswordId, clearValue);
        } catch (err) {
          downgradeRejected = err instanceof SecretFileProtectionError;
        }
        if (!downgradeRejected) return fail('unprotected vault downgrade rejected', 'accepted unprotected vault');
        writeFileSync(path, savedRaw);
        ctx.recorder.event('security-fu-49352.check', { name: 'site-vault-guards', ok: true });

        // 6. Unrelated shared secret path via createFileBackend keeps existing behavior
        const backend = createFileBackend();
        await backend.set(sharedId, sharedValue);
        if ((await backend.get(sharedId)) !== sharedValue) {
          return fail('unrelated shared secret behavior', 'shared secret round-trip failed');
        }
        ctx.recorder.event('security-fu-49352.check', { name: 'unrelated-path', ok: true });

        ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 6 });
        return { ok: true };
      } finally {
        setSecretFileSyncHooksForTest(null);
        if (prevDir) setElanousConfigDir(prevDir, prevSource);
        else resetElanousConfigDir();
        if (existsSync(home)) rmSync(home, { recursive: true, force: true });
      }
    },
  },
];
