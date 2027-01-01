import { enrollmentPolicy } from '../relay/enrollment-policy.js';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFileLockSync } from '../storage/file-lock.js';
import { jsonObject, readKept, writeKept } from '../storage/kept-file.js';
import { agreeToPrivacy, consentAskedBy, PolicyConsentRequiredError } from './member-consent.js';
import { issueToPrivateFile } from './member-key-token-cli.js';
import type { IssuedMemberKey } from '../nexus/members/member-store.js';
import { writeRelayMemberKeyBinding } from '../relay/member-key-binding.js';

const ORIGIN = 'https://api.elanous.ai';
const MAX_CONFIG_BYTES = 1024 * 1024;
/** The computer is connected but its address does not answer yet: `refused` is an answer, `later` may pass by itself. */
export type RelayAddressNotReady = 'refused' | 'later';
export class RelayAddressNotReadyError extends Error {
  constructor(readonly why: RelayAddressNotReady, readonly retry: boolean, readonly status?: number) { super('릴레이 등록을 마치지 못했습니다.'); }
}

/** One wording for every command that connects this computer. */
export function relayAddressNotReadyMessage(why: RelayAddressNotReady): string {
  return '연결됐어요. 주소는 아직 준비되지 않았어요. '
    + (why === 'refused' ? '핸들을 정했는지, 연결한 컴퓨터가 너무 많지 않은지 확인해 주세요. ' : '')
    + '다시 시도: elanous member relay-enroll';
}

const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

type RelaySetting = { config: Record<string, unknown>; nexus: Record<string, unknown> | undefined; relay: Record<string, unknown> | undefined };

/** Read `config.json` without following symlinks; an unsafe file is refused, a missing one is empty. */
export function readRelaySetting(configPath: string): RelaySetting {
  let config: Record<string, unknown> = {};
  let fd: number | undefined;
  try {
    fd = openSync(configPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_CONFIG_BYTES
      || (process.getuid && stat.uid !== process.getuid())) throw new Error();
    let own: Record<string, unknown> | undefined;
    try { own = jsonObject(readFileSync(fd, 'utf8')); } catch { /* there, but not readable: the last saved text answers */ }
    if (!own) { const read = readKept(configPath, jsonObject); if (typeof read === 'object') own = read.value; }
    if (!own) throw new Error();
    config = own;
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
  return { config, nexus, relay };
}

/** Swap in a new relay part atomically. The caller holds the config lock. */
export function writeRelaySetting(configPath: string, { config, nexus }: RelaySetting, relay: Record<string, unknown>): void {
  writeKept(configPath, JSON.stringify({ ...config, nexus: { ...nexus, relay } }, null, 2) + '\n', jsonObject, { mode: 0o600 });
}

/**
 * Inspect `config.json` without following symlinks and fail closed if the config is unsafe
 * or already holds a relay enrollment (`memberKeyFile` / `memberNexusUrl`).
 */
function assertRelayEnrollmentSlotFree(configPath: string): RelaySetting {
  const setting = readRelaySetting(configPath);
  const { relay } = setting;
  // Existing credentials belong to their own enrollment. Never silently
  // replace them, even if they happen to point at the same member service.
  if (relay?.memberKeyFile !== undefined || relay?.memberNexusUrl !== undefined) throw new Error();
  return setting;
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
  configDir: string; sessionToken: string; fetchImpl: typeof fetch; sleep?: (ms: number) => Promise<void>;
  /** Shows the new privacy policy and answers what the person said. Without it an unasked member is refused. */
  askPrivacy?: (privacy: string) => Promise<boolean>;
}): Promise<{ addressConflict?: true; addressNotReady?: RelayAddressNotReady; answer?: number }> {
  const configPath = join(input.configDir, 'config.json');
  const keyPath = join(input.configDir, 'relay-member-' + randomUUID() + '.key');
  let published = false;
  let bindingWritten = false;
  let issuedKeyId: string | undefined;
  let committed = false;
  let addressConflict = false;
  let addressNotReady: RelayAddressNotReady | undefined;
  let answer: number | undefined;
  try {
    // Step 1: Pre-check existing relay config/enrollment BEFORE issuing on the server.
    withFileLockSync(configPath + '.lock', () => {
      assertRelayEnrollmentSlotFree(configPath);
    });

    // Step 2: Issue a new relay key from the official member service.
    const issue = () => input.fetchImpl(ORIGIN + '/v1/member/keys', {
      method: 'POST', headers: { authorization: 'Bearer ' + input.sessionToken,
        'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ name: 'local-relay' }), credentials: 'omit', redirect: 'error',
      cache: 'no-store', signal: AbortSignal.timeout(10_000),
    });
    let response = await issue();
    const privacy = await consentAskedBy(response);
    if (privacy) {
      if (!await input.askPrivacy?.(privacy)) throw new PolicyConsentRequiredError(privacy);
      await agreeToPrivacy({ session: input.sessionToken, privacy, fetchImpl: input.fetchImpl });
      response = await issue();
    }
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
      const setting = assertRelayEnrollmentSlotFree(configPath);
      const { relay } = setting;
      writeRelaySetting(configPath, setting, { ...relay, memberKeyFile: keyPath, memberNexusUrl: ORIGIN,
        enabled: relay?.enabled ?? true, url: relay?.url ?? enrollmentPolicy.defaultRelayUrl,
        identityFile: relay?.identityFile ?? join(input.configDir,'relay','host-identity.json') });
    });
    committed = true;
    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    if (saved.nexus?.relay?.enabled) {
      // Wait between tries: a relay that is restarting usually answers a moment later.
      const sleep = input.sleep ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
      const lastStart = Date.now() + enrollmentPolicy.connectAddressMaxWaitMs;
      for (let tries = 1; ; tries++) {
        try { await enrollConnectedMemberRelay({configDir:input.configDir,fetchImpl:input.fetchImpl}); addressNotReady = undefined; answer = undefined; break; }
        catch (error) {
          // An offline relay must not undo the account connection, but the person is told the address is not there yet.
          addressConflict = error instanceof Error && error.message === '다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.';
          if (addressConflict) { addressNotReady = undefined; break; }
          addressNotReady = error instanceof RelayAddressNotReadyError ? error.why : 'later';
          answer = error instanceof RelayAddressNotReadyError ? error.status : undefined;
          const again = !(error instanceof RelayAddressNotReadyError) || error.retry;
          if (!again || tries >= enrollmentPolicy.connectAddressTries
            || Date.now() + enrollmentPolicy.connectAddressRetryMs > lastStart) break;
          // The next try starts after a pause, so a busy member server is not asked in a tight loop.
          await sleep(enrollmentPolicy.connectAddressRetryMs);
        }
      }
    }
    return addressConflict ? { addressConflict: true } : addressNotReady ? { addressNotReady, ...(addressNotReady === 'refused' && answer ? { answer } : {}) } : {};
  } catch (error) {
    if (!committed && bindingWritten) { try { unlinkSync(keyPath + '.binding.json'); } catch { /* report only generic failure */ } }
    if (!committed && published) { try { unlinkSync(keyPath); } catch { /* report only generic failure */ } }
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
    if (error instanceof PolicyConsentRequiredError) throw error;
    throw new Error('회원 릴레이 키를 안전하게 연결하지 못했습니다.');
  }
}

export type EnrolledComputer={user:string;ownerMemberId:string;serverId:string};
/** Reuse the existing private member credential; takeover is a one-shot explicit action. */
export async function enrollConnectedMemberRelay(input:{configDir:string;takeover?:boolean;fetchImpl?:typeof fetch}):Promise<EnrolledComputer|undefined> {
  const configPath=join(input.configDir,'config.json');
  const config=JSON.parse(readFileSync(configPath,'utf8'));
  const relay=config.nexus?.relay;
  if(!relay?.memberKeyFile||!relay?.memberNexusUrl||!relay?.url)throw new Error('릴레이 회원 연결을 먼저 완료해 주세요.');
  const { loadOrCreateRelayHostIdentity, validateRelayUrl }=await import('../relay/host-connector.js');
  const { enrollRelayHost, RelayEnrollmentAnswerError }=await import('../relay/host-enrollment-client.js');
  const { readRelayMemberKeyFile }=await import('../relay/member-token-provider.js');
  const { isAbsolute, resolve }=await import('node:path');
  const identity=await loadOrCreateRelayHostIdentity(relay.identityFile ? resolve(input.configDir,relay.identityFile) : join(input.configDir,'relay','host-key.json')) /* the daemon's own default */;
  try {
    const lease=await enrollRelayHost({config:{nexusUrl:relay.memberNexusUrl,readMemberKey:()=>readRelayMemberKeyFile(isAbsolute(relay.memberKeyFile)?relay.memberKeyFile:resolve(input.configDir,relay.memberKeyFile)),fetchImpl:input.fetchImpl,takeover:input.takeover},relayUrl:validateRelayUrl(relay.url),serverId:identity.serverId,signingKey:identity.hostSigningKey});
    lease.stop();
    // A relay without self-enrollment answers 404: a daemon goes on as before, but a person who asked is told.
    if(!lease.enrolled)throw new RelayAddressNotReadyError('later',false);
    return lease.attestation&&{user:lease.attestation.user,ownerMemberId:lease.attestation.ownerMemberId,serverId:identity.serverId};
  } catch(error) {
    if(error instanceof Error && error.message==='another computer already answers this address')throw new Error('다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.');
    if(error instanceof RelayAddressNotReadyError)throw error;
    const refused=error instanceof Error&&error.message==='member relay enrollment refused';
    throw new RelayAddressNotReadyError(refused?'refused':'later',!refused,error instanceof RelayEnrollmentAnswerError?error.status:undefined);
  }
}
