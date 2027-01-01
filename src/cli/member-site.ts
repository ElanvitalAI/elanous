// A member's published pages from this computer: put a folder up, take it back, and bring in what visitors sent (MEMBER-WEB-PUBLISH).
// Machine words only; the app says them in the person's language.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { newSiteKeys, openSiteMessage, type SealedMessage } from '../members/site-seal.js';
import { getSecretAsync, setSecretAsync } from '../nexus/config/secrets/index.js';
import { agreeToPrivacy, consentAskedBy } from './member-consent.js';
import { MEMBER_SITE_KEY_ID } from './credentials-migration-bundle.js';
import { writeBackupPrivate } from './private-file.js';

const ORIGIN = 'https://api.elanous.ai';
export interface MemberSiteInput {
  configDir: string;
  /** The app's sign-in, from standard input or a private file. Never an argument, never printed. */
  session: string;
  fetchImpl?: typeof fetch;
  secrets?: { get(id: string): Promise<string | undefined>; set(id: string, value: string): Promise<void> };
}
/** `code` is what the server or this computer said, e.g. `too-many-pages`, `asks-password`; `file` names the file it is about. */
export class MemberSiteError extends Error { constructor(readonly code: string, readonly file?: string, readonly waiting?: number, readonly privacy?: string) { super(code); } }

export const PARTS_NEXT_VERSION = 'takes-bookings-next-version';
/** The one line a person reads for that stop. */
export const PARTS_NEXT_VERSION_LINE = '예약을 받는 페이지 공개는 다음 판부터 됩니다. / A page that takes bookings can be published from the next version.';

export interface MemberSite { slug: string; number: number | null; shown: boolean; blockedFor: string | null; deletedAt: string | null; waiting: number; versions: number[] }
/** One thing a visitor sent, opened on this computer. */
export interface SiteMessage { id: string; part: string; slots: string[]; content: unknown; receivedAt: string }

async function ask(input: MemberSiteInput, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  if (!/^eds_[A-Za-z0-9_-]+$/.test(input.session)) throw new MemberSiteError('no-session');
  let answer: Response;
  try {
    answer = await (input.fetchImpl ?? fetch)(`${ORIGIN}/v1/members/sites${path}`, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${input.session}` },
      credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(init.method === 'PUT' ? 120_000 : 15_000) }); // 25 MB on a slow line; a short question otherwise
  } catch { throw new MemberSiteError('offline'); }
  if (answer.status === 401) throw new MemberSiteError('no-session');
  const privacy = await consentAskedBy(answer.clone());
  const body = await answer.json().catch(() => null) as Record<string, unknown> | null;
  if (answer.ok && body) return body;
  const word = body?.outcome ?? body?.error;
  if (answer.status < 500 && typeof word === 'string' && /^[a-z-]+$/.test(word)) throw new MemberSiteError(word, typeof body?.file === 'string' ? body.file : undefined, typeof body?.waiting === 'number' ? body.waiting : undefined, privacy ?? undefined);
  throw new MemberSiteError('offline');
}
const post = (input: MemberSiteInput, slug: string, act: string, body: unknown = {}) => ask(input, `/${encodeURIComponent(slug)}/${act}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** The key pair of this member's pages: the private half in the personal vault, so a new computer gets it back with the backup. */
async function keys(input: MemberSiteInput): Promise<{ publicKey: string; privateKey: string }> {
  const store = input.secrets ?? { get: getSecretAsync, set: setSecretAsync }, kept = await store.get(MEMBER_SITE_KEY_ID);
  if (kept) {
    const [publicKey, privateKey, more] = kept.split('.');
    if (!publicKey || !privateKey || more !== undefined) throw new MemberSiteError('key-unreadable');
    return { publicKey, privateKey };
  }
  const made = await newSiteKeys();
  await store.set(MEMBER_SITE_KEY_ID, `${made.publicKey}.${made.privateKey}`);
  return made;
}
/** The number this computer goes by when it receives. It is not a secret: the sign-in opens the door, this says which computer it is. */
function receiver(input: MemberSiteInput, make: boolean): string | null {
  const file = join(input.configDir, 'member-site.json');
  if (existsSync(file)) {
    const { receiver: kept } = JSON.parse(readFileSync(file, 'utf8')) as { receiver?: unknown };
    if (typeof kept === 'string' && kept) return kept;
  }
  if (!make) return null;
  const made = randomUUID();
  writeBackupPrivate(file, JSON.stringify({ receiver: made }));
  return made;
}

/** Every file of the folder, `parts.json` apart. Hidden files stay here; a link out of the folder stops the whole thing. */
function filesOf(folder: string): { path: string; bytes: Buffer }[] {
  const found: { path: string; bytes: Buffer }[] = [];
  const walk = (at: string, under: string) => {
    for (const name of readdirSync(at).sort()) {
      if (name.startsWith('.') || (!under && name === 'parts.json')) continue;
      const full = join(at, name), path = under ? `${under}/${name}` : name, kind = lstatSync(full);
      if (kind.isDirectory()) walk(full, path);
      else if (kind.isFile()) found.push({ path, bytes: readFileSync(full) });
      else throw new MemberSiteError('file-kind', path);
    }
  };
  walk(folder, '');
  return found;
}

/**
 * Puts a folder up under `name`. What visitors send comes to this computer from now on; `movedHere` says another computer received until now.
 * When messages wait that only the other computer can open, it stops with `unread-on-other-computer`; `takeOver` goes on without them.
 */
export async function publishMemberSite(input: MemberSiteInput & { folder: string; name: string; takeOver?: boolean; askPrivacy?: (privacy: string) => Promise<boolean> }): Promise<{ number: number; movedHere?: true }> {
  const folder = resolve(input.folder);
  if (!existsSync(join(folder, 'index.html'))) throw new MemberSiteError('no-first-page');
  const files = filesOf(folder), partsFile = join(folder, 'parts.json');
  let parts: unknown;
  try { parts = existsSync(partsFile) ? JSON.parse(readFileSync(partsFile, 'utf8')) : undefined; } catch { throw new MemberSiteError('bad-parts', 'parts.json'); }
  // A-BOOKING-PAGE-IS-NOT-PUBLISHED-YET (1 January): nothing on this computer fetches what visitors send to a published page, so a
  // booking made there never reaches the owner and is dropped by the server after its days. Until the fetching is in a version, a
  // page that takes bookings or requests does not go out. A page without parts is published as before.
  if (parts !== undefined) throw new MemberSiteError(PARTS_NEXT_VERSION, 'parts.json');
  const list = Buffer.from(JSON.stringify({ files: files.map(({ path, bytes }) => ({ path, size: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') })),
    ...(parts === undefined ? {} : { parts, publicKey: (await keys(input)).publicKey, receiver: receiver(input, true), ...(input.takeOver ? { takeOver: true } : {}) }) }));
  const size = Buffer.alloc(4); size.writeUInt32BE(list.byteLength);
  const body = new Uint8Array(Buffer.concat([size, list, ...files.map(file => file.bytes)]));
  const put = () => ask(input, `/${encodeURIComponent(input.name)}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-elanous-asks-consent': '1' }, body });
  const done = await put().catch(async (error: unknown) => {
    if (!(error instanceof MemberSiteError) || !error.privacy || !await input.askPrivacy?.(error.privacy)) throw error;
    await agreeToPrivacy({ session: input.session, privacy: error.privacy, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
    return put();
  });
  return { number: Number(done.number), ...(done.movedHere === true ? { movedHere: true as const } : {}) };
}
export const listMemberSites = async (input: MemberSiteInput) => (await ask(input, '')).sites as MemberSite[];
export const rollbackMemberSite = async (input: MemberSiteInput, name: string, number?: number) => ({ number: Number((await post(input, name, 'rollback', number === undefined ? {} : { number })).number) });
export const changeMemberSite = async (input: MemberSiteInput, name: string, to: 'hide' | 'delete' | 'restore') => (await post(input, name, to)).done === true;
export const setSiteSlots = async (input: MemberSiteInput, name: string, part: string, slots: readonly string[], closed: boolean) => (await post(input, name, closed ? 'close-slots' : 'open-slots', { part, slots })).done === true;
export const cancelSiteMessage = async (input: MemberSiteInput, name: string, id: string) => (await post(input, name, 'cancel', { id })).done === true;

/**
 * Brings in what waits for this computer. `save` keeps one message for good and answers when that is done; only then does our
 * server let go of it. Saving the same id twice must be harmless: an answer lost on the way brings the message again.
 */
export async function collectSiteMessages(input: MemberSiteInput, name: string, save: (message: SiteMessage) => Promise<void>): Promise<{ saved: number; unreadable: string[] }> {
  const me = receiver(input, false);
  if (!me) throw new MemberSiteError('other-computer');
  const { privateKey } = await keys(input);
  let saved = 0;
  const unreadable = new Set<string>();
  for (;;) {
    const { messages } = await post(input, name, 'waiting', { receiver: me }) as { messages: (SealedMessage & { receivedAt: string })[] };
    const fresh = messages.filter(message => !unreadable.has(message.id));
    if (!fresh.length) return { saved, unreadable: [...unreadable] };
    const kept: string[] = [];
    for (const message of fresh) {
      let content: unknown;
      // Locked with another key or changed on the way: it stays on the server, and the person hears that there is one.
      try { content = await openSiteMessage(privateKey, message); } catch { unreadable.add(message.id); continue; }
      await save({ id: message.id, part: message.part, slots: [...message.slots], content, receivedAt: message.receivedAt });
      kept.push(message.id);
    }
    if (kept.length) await post(input, name, 'stored', { receiver: me, ids: kept });
    saved += kept.length;
  }
}
