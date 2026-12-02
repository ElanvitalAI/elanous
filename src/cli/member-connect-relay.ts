import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLockSync } from '../storage/file-lock.js';
import { issueToPrivateFile } from './member-key-token-cli.js';
import type { IssuedMemberKey } from '../nexus/members/member-store.js';
import { writeRelayMemberKeyBinding } from '../relay/member-key-binding.js';

const ORIGIN = 'https://api.elanous.ai';
const MAX_CONFIG_BYTES = 1024 * 1024;
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Inspect `config.json` without following symlinks and fail closed if the config is unsafe
 * or already holds a relay enrollment (`memberKeyFile` / `memberNexusUrl`).
 */
function assertRelayEnrollmentSlotFree(configPath: string): {
  config: Record<string, unknown>;
  nexus: Record<string, unknown> | undefined;
  relay: Record<string, unknown> | undefined;
} {
  let config: Record<string, unknown> = {};
  let fd: number | undefined;
  try {
    fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CONFIG_BYTES
      || (process.getuid && stat.uid !== process.getuid())) throw new Error();
    const parsed: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!object(parsed)) throw new Error();
    config = parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // A dangling symlink is not an absent config.
    try { lstatSync(configPath); throw new Error(); }
    catch (missing) { if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing; }
  } finally { if (fd !== undefined) closeSync(fd); }
  if (config.nexus !== undefined && !object(config.nexus)) throw new Error();
  const nexus = config.nexus as Record<string, unknown> | undefined;
  if (nexus?.relay !== undefined && !object(nexus.relay)) throw new Error();
  const relay = nexus?.relay as Record<string, unknown> | undefined;
  // Existing credentials belong to their own enrollment. Never silently
  // replace them, even if they happen to point at the same member service.
  if (relay?.memberKeyFile !== undefined || relay?.memberNexusUrl !== undefined) throw new Error();
  return { config, nexus, relay };
}

/**
 * Deliver a newly issued key directly to this machine; never accept a caller key.
 * Contract (MEMBER-KEY-RETRY-ORDER):
 *   1. Pre-check local config/enrollment under lock BEFORE any network call (prevents orphan server keys).
 *   2. Issue via POST /v1/member/keys.
 *   3. Re-check under lock and commit atomically; if commit fails (including concurrent retry race),
 *      clean up local files AND revoke the issued key on the server (DELETE /v1/member/keys/:id).
 */
export async function connectMemberRelay(input: {
  configDir: string; sessionToken: string; fetchImpl: typeof fetch;
}): Promise<void> {
  const configPath = join(input.configDir, 'config.json');
  const keyPath = join(input.configDir, 'relay-member-' + randomUUID() + '.key');
  let published = false;
  let bindingWritten = false;
  let issuedKeyId: string | undefined;
  let committed = false;
  try {
    // Step 1: Pre-check existing relay config/enrollment BEFORE issuing on the server.
    withFileLockSync(configPath + '.lock', () => {
      assertRelayEnrollmentSlotFree(configPath);
    });

    // Step 2: Issue a new relay key from the official member service.
    const response = await input.fetchImpl(ORIGIN + '/v1/member/keys', {
      method: 'POST', headers: { authorization: 'Bearer ' + input.sessionToken,
        'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name: 'local-relay' }), credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 201) { await response.body?.cancel(); throw new Error(); }
    const value: unknown = await response.json();
    if (!object(value) || typeof value.key !== 'string' || !/^emk_[A-Za-z0-9]{1,43}$/.test(value.key)
      || typeof value.id !== 'string' || !/^[a-f0-9-]{36}$/.test(value.id)) throw new Error();
    issuedKeyId = value.id;

    // Step 3: Persist privately, re-verify under lock (racing retries fail closed), and commit.
    // Reuse the issuer's exclusive 0600 writer and fsync behavior. The response
    // is private in-memory delivery, never a log, shell argument or artifact.
    issueToPrivateFile(keyPath, deliver => { deliver(value as unknown as IssuedMemberKey); return value as unknown as IssuedMemberKey; });
    published = true;
    writeRelayMemberKeyBinding(keyPath, value.id, value.key);
    bindingWritten = true;
    withFileLockSync(configPath + '.lock', () => {
      const { config, nexus, relay } = assertRelayEnrollmentSlotFree(configPath);
      const next = { ...config, nexus: { ...nexus, relay: { ...relay,
        memberKeyFile: keyPath, memberNexusUrl: ORIGIN } } };
      const temporary = configPath + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(temporary, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        renameSync(temporary, configPath);
      } finally { try { unlinkSync(temporary); } catch { /* already committed */ } }
    });
    committed = true;
  } catch {
    if (bindingWritten) { try { unlinkSync(keyPath + '.binding.json'); } catch { /* report only generic failure */ } }
    if (published) { try { unlinkSync(keyPath); } catch { /* report only generic failure */ } }
    if (issuedKeyId && !committed) {
      try {
        const revoked = await input.fetchImpl(`${ORIGIN}/v1/member/keys/${encodeURIComponent(issuedKeyId)}`, {
          method: 'DELETE',
          headers: { authorization: 'Bearer ' + input.sessionToken, accept: 'application/json' },
          credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
        });
        await revoked.body?.cancel();
      } catch { /* best-effort server revocation; surface generic failure */ }
    }
    throw new Error('회원 릴레이 키를 안전하게 연결하지 못했습니다.');
  }
}
