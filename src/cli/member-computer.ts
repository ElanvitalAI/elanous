/**
 * «Connect this computer» for a person who is already signed in to the app: no browser, no code to copy.
 * The app's own sign-in makes one relay key for this computer, and the same person takes it back.
 */
import { existsSync, unlinkSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import spaceYaml from '../../graphs/policies/member-personal-space.yaml';
import { enrollmentPolicy as policy } from '../relay/enrollment-policy.js';
import { readRelayMemberKeyId } from '../relay/member-key-binding.js';
import { createRelayMemberTokenProvider, readRelayMemberKeyFile } from '../relay/member-token-provider.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { PolicyConsentRequiredError } from './member-consent.js';
import { connectMemberRelay, enrollConnectedMemberRelay, readRelaySetting, RelayAddressNotReadyError, writeRelaySetting } from './member-connect-relay.js';

const ORIGIN = 'https://api.elanous.ai';
const PUBLIC_DOMAIN = (spaceYaml as unknown as { space: { public_domain: string } }).space.public_domain;
const HANDLE = /^[a-z][a-z0-9]{2,19}$/;

export type MemberComputerCode = 'NO_SESSION' | 'NO_HANDLE' | 'TOO_MANY_COMPUTERS' | 'ADDRESS_TAKEN' | 'NOT_IN_PLAN'
  | 'POLICY_CONSENT_REQUIRED' | 'OTHER_ACCOUNT' | 'SET_BY_HAND' | 'OFFLINE' | 'FAILED';
export class MemberComputerError extends Error {
  constructor(readonly code: MemberComputerCode) { super(code); }
}
export interface MemberComputerState {
  state: 'connected' | 'address-not-ready' | 'not-connected' | 'other-account';
  address?: string;
}
export interface MemberComputerInput {
  configDir: string;
  /** The app's sign-in, from standard input or a private file. Never an argument, never printed. */
  session: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

type Me = { id: string; handle: string | null };
type Relay = Record<string, unknown>;
type Seen = MemberComputerState & { reason?: MemberComputerCode; dead?: true };

const configFile = (input: MemberComputerInput) => join(input.configDir, 'config.json');
const fetchOf = (input: MemberComputerInput) => input.fetchImpl ?? fetch;
const addressOf = (handle: string) => `https://${handle}.${PUBLIC_DOMAIN}`;
const holdsKey = (relay: Relay) => typeof relay.memberKeyFile === 'string' && typeof relay.memberNexusUrl === 'string';
const shown = ({ state, address }: MemberComputerState): MemberComputerState => ({ state, ...(address ? { address } : {}) });

function relayOf(input: MemberComputerInput): Relay {
  try { return readRelaySetting(configFile(input)).relay ?? {}; }
  catch { throw new MemberComputerError('FAILED'); }
}
function keyFileOf(input: MemberComputerInput, relay: Relay): string {
  const file = String(relay.memberKeyFile);
  return isAbsolute(file) ? file : resolve(input.configDir, file);
}
function refusal(status: number | undefined, member: Me): MemberComputerCode | undefined {
  if (status === 403) return member.handle ? 'NOT_IN_PLAN' : 'NO_HANDLE';
  return status === 409 ? 'TOO_MANY_COMPUTERS' : undefined;
}

/** One question to the member service with the app's sign-in. Its body is never repeated to the person. */
async function ask(input: MemberComputerInput, path: string, method: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetchOf(input)(ORIGIN + path, {
      method, headers: { authorization: 'Bearer ' + input.session, accept: 'application/json' },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(policy.requestTimeoutMs),
    });
  } catch { throw new MemberComputerError('OFFLINE'); }
  if (response.status === 401) throw new MemberComputerError('NO_SESSION');
  if (response.status >= 500 || response.status === 429) throw new MemberComputerError('OFFLINE');
  return response;
}

async function me(input: MemberComputerInput): Promise<Me> {
  if (!/^eds_[A-Za-z0-9_-]+$/.test(input.session)) throw new MemberComputerError('NO_SESSION');
  const response = await ask(input, '/v1/members', 'GET');
  const body = response.ok ? await response.json().catch(() => null) as { member?: { id?: unknown; handle?: unknown } } | null : null;
  const member = body?.member;
  if (typeof member?.id !== 'string') throw new MemberComputerError('FAILED');
  return { id: member.id, handle: typeof member.handle === 'string' && HANDLE.test(member.handle) ? member.handle : null };
}

/** The address is asked the way a visitor asks it: a saved setting or a signed lease alone is not «connected». */
async function addressAnswers(input: MemberComputerInput, relay: Relay, computer: { user: string; serverId: string }): Promise<boolean> {
  try {
    const mint = createRelayMemberTokenProvider({ nexusUrl: String(relay.memberNexusUrl), fetchImpl: fetchOf(input),
      readMemberKey: () => readRelayMemberKeyFile(keyFileOf(input, relay)) });
    const token = await mint(computer.serverId);
    const answer = await fetchOf(input)(addressOf(computer.user) + '/', { headers: { authorization: 'Bearer ' + token },
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(policy.requestTimeoutMs) });
    await answer.body?.cancel();
    return answer.status < 400;
  } catch { return false; }
}

async function look(input: MemberComputerInput, member: Me): Promise<Seen> {
  const relay = relayOf(input);
  if (!holdsKey(relay)) return { state: 'not-connected' };
  const waiting: Seen = { state: 'address-not-ready', ...(member.handle ? { address: addressOf(member.handle) } : {}) };
  if (relay.enabled !== true || typeof relay.url !== 'string') return waiting;
  try {
    const computer = await enrollConnectedMemberRelay({ configDir: input.configDir, fetchImpl: fetchOf(input) });
    if (!computer) return waiting;
    if (computer.ownerMemberId !== member.id) return { state: 'other-account' };
    return await addressAnswers(input, relay, computer) ? { state: 'connected', address: addressOf(computer.user) } : waiting;
  } catch (error) {
    if (error instanceof RelayAddressNotReadyError) {
      // The key was taken back somewhere else (the website, or the account is gone): this computer is not connected.
      if (error.status === 401) return { state: 'not-connected', dead: true };
      const reason = refusal(error.status, member);
      return { ...waiting, ...(reason ? { reason } : {}) };
    }
    const taken = error instanceof Error && error.message === '다른 컴퓨터가 이미 이 주소에 응답하고 있습니다.';
    return taken ? { ...waiting, reason: 'ADDRESS_TAKEN' } : waiting;
  }
}

/** The running daemon needs a moment to pick up a new setting. */
async function settle(input: MemberComputerInput, member: Me, first: Seen): Promise<Seen> {
  // A plain pause between looks; a scene passes its own so that it never waits.
  const sleep = input.sleep ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  let now = first;
  for (let tries = 1; tries < policy.connectAddressTries && now.state === 'address-not-ready' && !now.reason; tries++) {
    // Wait before looking again: the running program reads the new setting a moment after it is written.
    await sleep(policy.connectAddressRetryMs);
    now = await look(input, member);
  }
  return now;
}

/** Take the key out of this computer's setting and delete its files. The daemon then has nothing to connect with. */
function forget(input: MemberComputerInput): void {
  const path = configFile(input);
  let keyFile: string | undefined;
  withFileLockSync(path + '.lock', () => {
    const setting = readRelaySetting(path);
    const relay = { ...setting.relay };
    if (typeof relay.memberKeyFile === 'string') keyFile = keyFileOf(input, relay);
    delete relay.memberKeyFile;
    delete relay.memberNexusUrl;
    delete relay.enabled;
    if (relay.url === policy.defaultRelayUrl) delete relay.url;
    writeRelaySetting(path, setting, relay);
  });
  if (!keyFile) return;
  for (const file of [keyFile + '.binding.json', keyFile]) if (existsSync(file)) unlinkSync(file);
}

/** The server first: a key that could not be taken back there keeps its files here, so the person can try again. */
async function takeBack(input: MemberComputerInput): Promise<void> {
  const keyId = readRelayMemberKeyId(input.configDir);
  // A key file an operator wrote has no record of its own number; a button never removes it.
  if (!keyId) throw new MemberComputerError('SET_BY_HAND');
  const response = await ask(input, `/v1/member/keys/${encodeURIComponent(keyId)}`, 'DELETE');
  await response.body?.cancel();
  // 404: already taken back, or another account's key. Either way this computer lets go of it.
  if (!response.ok && response.status !== 404) throw new MemberComputerError('FAILED');
  forget(input);
}

/** A key that was put here without the relay's address: the person asked to connect, so the blanks are filled. */
function fillSetting(input: MemberComputerInput): void {
  const path = configFile(input);
  withFileLockSync(path + '.lock', () => {
    const setting = readRelaySetting(path);
    writeRelaySetting(path, setting, { ...setting.relay, enabled: true, url: setting.relay?.url ?? policy.defaultRelayUrl });
  });
}

export async function memberComputerStatus(input: MemberComputerInput): Promise<MemberComputerState> {
  return shown(await look(input, await me(input)));
}

export async function connectMemberComputer(input: MemberComputerInput): Promise<MemberComputerState> {
  const member = await me(input);
  if (!member.handle) throw new MemberComputerError('NO_HANDLE');
  const relay = relayOf(input);
  if (holdsKey(relay)) {
    if (relay.enabled !== true || typeof relay.url !== 'string') fillSetting(input);
    const now = await look(input, member);
    if (now.state === 'other-account') throw new MemberComputerError('OTHER_ACCOUNT');
    if (now.reason) throw new MemberComputerError(now.reason);
    if (!now.dead) return shown(await settle(input, member, now));
    if (!readRelayMemberKeyId(input.configDir)) throw new MemberComputerError('SET_BY_HAND');
    forget(input);
  }
  let made: Awaited<ReturnType<typeof connectMemberRelay>>;
  try {
    made = await connectMemberRelay({ configDir: input.configDir, sessionToken: input.session, fetchImpl: fetchOf(input),
      ...(input.sleep ? { sleep: input.sleep } : {}) });
  } catch (error) { throw new MemberComputerError(error instanceof PolicyConsentRequiredError ? 'POLICY_CONSENT_REQUIRED' : 'FAILED'); }
  const reason = made.addressConflict ? 'ADDRESS_TAKEN' : refusal(made.answer, member);
  if (reason) {
    // The button says «not connected» after a refusal, so nothing half-made may stay behind.
    await takeBack(input);
    throw new MemberComputerError(reason);
  }
  return shown(await settle(input, member, await look(input, member)));
}

export async function disconnectMemberComputer(input: MemberComputerInput): Promise<MemberComputerState> {
  await me(input);
  if (holdsKey(relayOf(input))) await takeBack(input);
  return { state: 'not-connected' };
}
