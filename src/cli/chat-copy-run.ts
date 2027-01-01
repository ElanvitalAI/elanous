/** `eln chat-copy`: the locked copy of this person's own chats in their space, with the sign-in saved on this computer and the keys of their own vault.
 *  Off until turned on. A company's vault is never used: an account of a company gets no copy. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/chat-copy.yaml';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { listSessions, loadSession } from '../session/index.js';
import { lockedWithAnother, weighCopies, type CopyCall, type CopyKeys } from '../session/locked-copy.js';
import { finishOff, leaveLater, offElsewhere, readCopySwitch, retryOff, runCopy, turnCopyOff, turnCopyOn, type CopyRun, type CopySwitchDeps } from '../session/locked-copy-switch.js';
import { memberSignInHeader, savedMemberSession } from './design-sync-run.js';
import { memberBaseUrl } from './secret-backup-cli.js';
import { memberVaultSyncContext } from './secret-backup-service.js';

/** What the person is told once, before the switch goes on. The settings page shows the same words. */
export const CHAT_COPY_SENTENCE_KO = '내 대화의 잠긴 사본을 내 공간에 둡니다. 컴퓨터가 모두 꺼져 있어도, 이 금고가 있는 승인된 내 컴퓨터와 폰은 모두 이 대화를 읽을 수 있습니다. 서버는 글과 제목을 보지 못하고 개수와 크기, 시각만 압니다. 끄면 사본을 모두 지웁니다.';
export const CHAT_COPY_SENTENCE = 'A locked copy of your own chats is kept in your space. Every approved computer and phone that has this vault can read these chats, also while all your computers are off. The server cannot see words or titles, only counts, sizes and times. Turning this off deletes every copy.';
export const CHAT_COPY_REMOVED_KO = '지웠습니다. 이제 열리지 않습니다. 서버의 백업에는 얼마 동안 남을 수 있습니다.';

export type ChatCopyRefused = 'no-answer' | 'not-open' | 'signed-out' | 'no-vault' | 'company';
export interface ChatCopyPlace { readonly base?: string; readonly session?: string | null; readonly fetchImpl?: typeof fetch; readonly stateDir?: string; readonly environment?: Readonly<Record<string, string | undefined>>;
  /** The keys of the person's own vault on this computer; `company`: the vault here belongs to a company; null: no vault was turned on here.
   *  `signed-out` and `no-answer`: the server was asked whose vault it is, and did not say. */
  readonly keys?: (base: string, session: string) => Promise<CopyKeys | 'company' | 'signed-out' | 'no-answer' | null> }

const LOOPBACK: ReadonlySet<string> = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** While the policy says closed, only a member server on this very machine is spoken to. */
export function chatCopyOpenFor(base: string): boolean {
  return policy.member_server === 'open' || LOOPBACK.has(new URL(base).hostname);
}

async function ownVaultKeys(base: string, session: string, stateDir: string, fetchImpl?: typeof fetch): ReturnType<NonNullable<ChatCopyPlace['keys']>> {
  const root = join(stateDir, 'secret-backup'), identityFile = join(root, 'identity.json');
  if (!existsSync(identityFile)) return null;
  JSON.parse(readFileSync(identityFile, 'utf8')); // a broken file here is no silence of the server
  let context;
  try { context = await memberVaultSyncContext({ baseUrl: base, identityFile, session, claim: { kind: 'personal' } }, { stateDir, ...(fetchImpl ? { fetch: fetchImpl } : {}) }); }
  catch (error) { if (error instanceof Error && /OWNER|COMPANY/iu.test(error.message)) return 'company';
    if (error instanceof Error && error.message.startsWith('BACKUP_ACCOUNT_UNKNOWN:401')) return 'signed-out';
    // A gateway in front of a server that is down answers with a page: that is no JSON.
    if (error instanceof SyntaxError || (error instanceof Error && /^BACKUP_(?:OFFLINE|TIMEOUT|RESPONSE_|ACCOUNT_UNKNOWN)/u.test(error.message))) return 'no-answer';
    throw error; }
  if (!context) return 'company'; // an organization's request context: never used for chats
  if (context.mark['x-elanous-vault-kind'] !== 'personal') return 'company'; // the vault recorded on this computer is a company's
  const { card } = context;
  return { recovery: { publicKey: card.recoveryPublic, secretKey: card.recoverySecret }, sender: { publicKey: card.senderPublic, privateKey: card.senderPrivate } };
}

/** The member server this computer is signed in to. The saved sign-in is used whatever server is named; `chatCopyOpenFor` decides which servers. */
const baseOf = (place: ChatCopyPlace): string => place.base ?? memberBaseUrl({ sessionFile: 'saved' }, place.environment ?? process.env);
/** The person's own road to their space, without any key. */
function ownRoad(place: ChatCopyPlace): { readonly base: string; readonly session: string; readonly call: CopyCall } | ChatCopyRefused {
  const base = baseOf(place);
  if (!chatCopyOpenFor(base)) return 'not-open';
  const session = place.session === undefined ? savedMemberSession() : place.session;
  if (!session) return 'signed-out';
  const fetchImpl = place.fetchImpl ?? fetch, who = memberSignInHeader(session);
  // Only the person's own road: the company's road is never asked from here.
  const call: CopyCall = (method, path, init) => fetchImpl(new URL(`/v1/members/files${path}`, base), { method, headers: { ...init?.headers, ...who }, ...(init?.body ? { body: init.body as never } : {}),
    redirect: 'error', signal: AbortSignal.timeout(policy.request_timeout_ms) }).catch(() => new Response(null, { status: 503 })); // no answer is an answer too: nothing was sent
  return { base, session, call };
}
export async function chatCopyDeps(place: ChatCopyPlace = {}): Promise<CopySwitchDeps | ChatCopyRefused> {
  const stateDir = place.stateDir ?? elanousStateRoot(), road = ownRoad(place);
  if (typeof road === 'string') return road;
  const keys = await (place.keys ?? ((b: string, s: string) => ownVaultKeys(b, s, stateDir, place.fetchImpl)))(road.base, road.session);
  if (keys === null) return 'no-vault';
  if (typeof keys === 'string') return keys;
  return { path: chatCopyStatePath(stateDir), keys, call: road.call, chats: () => listSessions(), load: id => loadSession(id) };
}
export const chatCopyStatePath = (stateDir: string = elanousStateRoot()): string => join(stateDir, 'chat-copy', 'state.json');

export interface ChatCopyStatus { readonly on: boolean; readonly since?: string; readonly chats: number; readonly pieces: number; readonly offElsewhereAt?: string; /** The person said «off», and the server still has copies. */ readonly leaving?: boolean }
export function chatCopyStatus(stateDir?: string): ChatCopyStatus {
  const kept = readCopySwitch(chatCopyStatePath(stateDir)), chats = Object.values(kept.chats);
  return { on: kept.on, ...(kept.onSince ? { since: kept.onSince } : {}), ...(kept.offElsewhereAt ? { offElsewhereAt: kept.offElsewhereAt } : {}), ...(kept.leaving ? { leaving: true } : {}), chats: chats.length, pieces: chats.reduce((sum, chat) => sum + chat.pieces.length, 0) };
}
/** What the settings page shows. `available: false`: nothing of it is shown. The server is asked only while the copy is on. */
export interface ChatCopyCard { readonly available: boolean; readonly on: boolean; readonly since?: string; readonly chats?: number; readonly bytes?: number; readonly usedBytes?: number; readonly limitBytes?: number; readonly lastCopyAt?: string; readonly needBytes?: number; readonly closed?: number;
  /** The person switched it off on another computer. */ readonly offElsewhereAt?: string;
  /** A round is under way: the numbers still grow. */ readonly working?: boolean;
  /** Switched off here, and some copies are still at the server: they are taken away at the next round. */ readonly leaving?: boolean;
  /** The server was not asked: `chats` is only what this computer sent. */ readonly ofThisComputer?: true;
  /** Copies in the same space that another computer of this person locked with a vault of its own: this computer cannot open them. */ readonly otherVault?: number }
export async function chatCopyCard(place: ChatCopyPlace = {}): Promise<ChatCopyCard> {
  if (!chatCopyOpenFor(baseOf(place))) return { available: false, on: false };
  const kept = readCopySwitch(chatCopyStatePath(place.stateDir));
  if (!kept.on) return { available: true, on: false, offElsewhereAt: kept.offElsewhereAt };
  const road = ownRoad(place), said = typeof road === 'string' ? null : await weighCopies(road.call);
  if (said && said.ticket !== kept.ticket && !kept.leaving) return await inTurn(async () => { // looked at again in turn: the switch may have been pressed here meanwhile
    if (readCopySwitch(chatCopyStatePath(place.stateDir)).ticket === kept.ticket) offElsewhere(chatCopyStatePath(place.stateDir));
    const now = readCopySwitch(chatCopyStatePath(place.stateDir));
    return { available: true, on: now.on, offElsewhereAt: now.offElsewhereAt };
  });
  // The server holds nothing any more: the «off» ends now, and not at the next wake.
  if (said && kept.leaving && !said.ticket && !said.chats && typeof road !== 'string') return await inTurn(async () => {
    const path = chatCopyStatePath(place.stateDir);
    if (readCopySwitch(path).leaving) await finishOff({ path, call: road.call });
    const now = readCopySwitch(path);
    return { available: true, on: now.on, ...(now.leaving ? { leaving: true } : {}) };
  });
  const others = said && kept.vault && typeof road !== 'string' ? await lockedWithAnother(road.call, said.copyIds.filter(id => !Object.values(kept.chats).some(chat => chat.copyId === id)), kept.vault) : 0;
  const there = !said && kept.leaving ? { chats: Object.keys(kept.chats).length, ofThisComputer: true as const } : said ? { chats: said.chats - others, bytes: said.bytes, usedBytes: said.usedBytes, limitBytes: said.limitBytes, ...(others ? { otherVault: others } : {}) } : null;
  return { available: true, on: true, since: kept.onSince, lastCopyAt: kept.lastCopyAt, needBytes: kept.needBytes, closed: typeof road === 'string' ? 401 : kept.closed, working: waiting > 0, leaving: kept.leaving, ...(there ?? {}) };
}

/** One at a time in this process: a round and the switch write the same small file. */
let last: Promise<unknown> = Promise.resolve(), waiting = 0;
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  waiting += 1;
  const mine = last.then(work).finally(() => { waiting -= 1; });
  last = mine.catch(() => undefined);
  return mine;
}

/** The switch of the settings page: on at once, or refused at once; the chats go up after it. */
export async function chatCopySwitchOn(place?: ChatCopyPlace): Promise<ChatCopyRefused | null> {
  const deps = await chatCopyDeps(place);
  if (typeof deps === 'string') return deps;
  const no = await inTurn(() => turnCopyOn(deps));
  if (no !== null) return no === 401 ? 'signed-out' : 'no-answer';
  void chatCopyRound(place).catch(() => undefined);
  return null;
}

export const chatCopyOn = (place?: ChatCopyPlace): Promise<CopyRun | ChatCopyRefused> => inTurn(async () => {
  const deps = await chatCopyDeps(place);
  if (typeof deps === 'string') return deps; // nothing is switched on where nothing could be sent
  const no = await turnCopyOn(deps);
  if (no !== null) return no === 401 ? 'signed-out' : 'no-answer';
  return await runCopy(deps);
});
export const chatCopyRound = (place?: ChatCopyPlace): Promise<CopyRun | ChatCopyRefused> => inTurn(async () => {
  if (!chatCopyStatus(place?.stateDir).on) return { on: false, copied: 0, newPieces: 0, sentBytes: 0, removed: 0 }; // off: no sign-in is read, no key is opened, nothing is asked
  if (chatCopyStatus(place?.stateDir).leaving) return await goOnLeaving(place); // taking away needs the sign-in, and no key of the vault
  const deps = await chatCopyDeps(place);
  return typeof deps === 'string' ? deps : await runCopy(deps);
});
async function goOnLeaving(place: ChatCopyPlace = {}): Promise<CopyRun | ChatCopyRefused> {
  const road = ownRoad(place);
  if (typeof road === 'string') return road;
  const gone = await finishOff({ path: chatCopyStatePath(place.stateDir), call: road.call });
  return { on: !gone.off, copied: 0, newPieces: 0, sentBytes: 0, removed: gone.removed };
}
/** The wake of the service (wireChatCopyWake). Costs one look at a small file unless an «off» is unfinished; nothing is asked while nobody is signed in,
 *  nor again with a sign-in that the server said has ended. */
let ended: string | undefined;
export const chatCopyWake = async (place: ChatCopyPlace = {}, now: Date = new Date()): Promise<{ readonly off: boolean } | null> => {
  if (!chatCopyStatus(place.stateDir).leaving) return null;
  const road = ownRoad(place);
  if (typeof road === 'string' || road.session === ended) return null;
  const call: CopyCall = async (...asked) => { const answer = await road.call(...asked); if (answer.status === 401) ended = road.session; return answer; };
  return await inTurn(() => retryOff({ path: chatCopyStatePath(place.stateDir), call, now, waitMs: policy.off_retry_first_wait_ms, longestMs: policy.off_retry_longest_wait_ms }));
};
/** Once, where the service starts, whatever else runs there. */
export function wireChatCopyWake(given: { readonly place?: ChatCopyPlace; readonly everyMs?: number } = {}): () => void {
  const timer = setInterval(() => { void chatCopyWake(given.place).catch(() => undefined); }, given.everyMs ?? policy.wake_every_ms); // wait-reason: the server may answer again at any time, and nobody tells
  timer.unref?.();
  return () => clearInterval(timer);
}
export const chatCopyOff = (place?: ChatCopyPlace): Promise<{ readonly off: boolean; readonly removed: number; readonly stillThere: number } | ChatCopyRefused> => inTurn(async () => {
  const deps = await chatCopyDeps(place);
  if (typeof deps !== 'string') return await turnCopyOff(deps);
  // The person's «off» counts although nobody can be asked now: nothing is sent from here on, and each later round tries to take away what is there.
  if ((deps === 'no-answer' || deps === 'signed-out') && chatCopyStatus(place?.stateDir).on) leaveLater(chatCopyStatePath(place?.stateDir));
  return deps === 'no-answer' ? { off: false, removed: 0, stillThere: -1 } : deps;
});
