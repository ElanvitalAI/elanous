// SHARE-INTO-CHAT-AND-ROOM (내부 문서 `SHARE-INTO-CHAT`) — what the small «where to?» window needs: the things to send, the
// chats and rooms to pick from, and the sending. Nothing leaves the page before the person presses Send, not even a file.
import type { DaemonClient } from './daemon-client';
import type { DaemonConfig } from './daemon-config';
import { buildPromptUserContentFromAttachments } from './attachment-content';
import { runChatTurnAcp } from './chat-runtime';
import { conversationTitle, plainTitle } from '@/components/chat/conversation-list-labels';
import { generateSessionId } from './daemon-session';
import { markChatDone, markChatRunning } from './running-chats';
import { answerSpoken, chatWasSpokenTo } from '@/voice/spoken-answers';
import { roomsApi, type RoomSummaryView } from './rooms-client';
import type { SessionStoreCard } from './sessions-store-api';
import { uploadAttachment, type AttachmentMeta } from './upload-attachment';
import { ATTACHMENT_MAX_BYTES } from '../../../../src/boot/attachment-policy';
import { cleanShared, saidWith, SHARED_MAX, SHARED_TEXT_MAX, withoutSecrets, type SharedKind, type SharedThing } from '../../../../src/share/shared-thing';

export const SHARE_EVENT = 'elanous:share';
/** Said to an open chat, so the line stands there at once. */
export const SHARED_INTO_CHAT_EVENT = 'elanous:shared-into-chat';
export interface SharedIntoChat { readonly sessionId: string; readonly text: string }

export interface ShareItem {
  readonly kind: SharedKind;
  readonly title: string;
  readonly text?: string;
  readonly url?: string;
  readonly href?: string;
  readonly file?: File;
  /** A drawing of the design engine; it is sent as a picture. */
  readonly svg?: string;
}
export interface ShareRequest {
  readonly items: readonly ShareItem[];
  /** The name of what arrived from another app: kept twice under one name, it is kept once. */
  readonly id?: string;
  readonly sent?: (how: 'sent' | 'kept') => void;
}

/** What the desktop window hands over: one thing, its file as base64. Anything else is not taken. */
export function shareRequestOf(detail: unknown): ShareRequest | null {
  const from = detail as { items?: readonly ShareItem[]; kind?: SharedKind; title?: string; text?: string; url?: string; file?: { name?: string; mime?: string; base64?: string } } | null;
  if (!from || typeof from !== 'object') return null;
  if (Array.isArray(from.items)) return from.items.length ? from as unknown as ShareRequest : null;
  if (!cleanShared({ kind: from.kind, title: from.title })) return null;
  let file: File | undefined;
  if (from.file) {
    if (typeof from.file.base64 !== 'string' || typeof from.file.name !== 'string') return null;
    try { file = new File([Uint8Array.from(atob(from.file.base64), (c) => c.charCodeAt(0))], from.file.name, { type: from.file.mime ?? '' }); } catch { return null; }
  }
  return { items: [{ kind: from.kind!, title: from.title!, ...(from.text ? { text: from.text } : {}), ...(from.url ? { url: from.url } : {}), ...(file ? { file } : {}) }] };
}

/** Opens the window. False: no window is on this page. */
export const askWhereTo = (request: ShareRequest): boolean => !window.dispatchEvent(new CustomEvent(SHARE_EVENT, { cancelable: true, detail: request }));

/** Why these things cannot be sent, before anything is sent. */
export function shareProblem(items: readonly ShareItem[]): 'too-many' | 'too-big' | null {
  if (items.length > SHARED_MAX) return 'too-many';
  return items.some((i) => (i.file?.size ?? 0) > ATTACHMENT_MAX_BYTES) ? 'too-big' : null;
}
/** Did an address of these carry a key that is taken out? */
export const keysTakenOut = (items: readonly ShareItem[]): boolean => items.some((i) => (i.url ? (withoutSecrets(i.url)?.removed ?? 0) > 0 : false));

export type SharePlace =
  | { readonly kind: 'new' }
  | { readonly kind: 'chat'; readonly id: string; readonly title: string; readonly at: string; readonly projectId?: string }
  | { readonly kind: 'room'; readonly id: string; readonly title: string; readonly room: RoomSummaryView; readonly people: readonly string[]; readonly bots: readonly { readonly address: string; readonly name: string }[] };
export const placeKey = (place: SharePlace): string => (place.kind === 'new' ? 'new' : `${place.kind}:${place.id}`);

export interface SharePlaces { readonly chats: readonly Extract<SharePlace, { kind: 'chat' }>[]; readonly rooms: readonly Extract<SharePlace, { kind: 'room' }>[]; readonly missing: readonly ('chats' | 'rooms')[] }

export async function loadSharePlaces(client: DaemonClient): Promise<SharePlaces> {
  const [chats, rooms, bots, catalog] = await Promise.allSettled([
    client.fetchJson<{ sessions?: SessionStoreCard[] }>('/v1/sessions/store'),
    roomsApi.home(client),
    client.fetchJson<{ personas?: readonly { personaId: string; displayName: string }[] }>('/v1/personas'),
    roomsApi.catalog(client),
  ]);
  const names = new Map<string, string>();
  if (catalog.status === 'fulfilled') for (const a of catalog.value.agents) names.set(a.address, a.label);
  if (bots.status === 'fulfilled') for (const p of bots.value.personas ?? []) names.set(`bot:${p.personaId}`, p.displayName);
  const me = rooms.status === 'fulfilled' ? rooms.value.me.address : '';
  return {
    chats: chats.status !== 'fulfilled' ? [] : [...(chats.value.sessions ?? [])]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .map((c) => ({ kind: 'chat' as const, id: c.id, title: plainTitle(c.title) || conversationTitle({ lastMsgPreview: c.preview } as never), at: c.updatedAt, ...(c.projectId ? { projectId: c.projectId } : {}) })),
    rooms: rooms.status !== 'fulfilled' ? [] : [...rooms.value.rooms].sort((a, b) => b.lastAt - a.lastAt).map((room) => ({
      kind: 'room' as const, id: room.id, title: room.title, room,
      people: room.members.filter((m) => m.address !== me).map((m) => m.name ?? m.address.replace(/^human:/, '')),
      bots: room.agents.map((address) => ({ address, name: names.get(address) ?? address.replace(/^[a-z]+:/, '') })),
    })),
    missing: [...(chats.status === 'rejected' ? ['chats' as const] : []), ...(rooms.status === 'rejected' ? ['rooms' as const] : [])],
  };
}

async function pictureOf(svg: string, name: string): Promise<File | undefined> {
  const size = /viewBox="[\d.-]+ [\d.-]+ ([\d.]+) ([\d.]+)"/.exec(svg) ?? /width="([\d.]+)"[^>]*height="([\d.]+)"/.exec(svg);
  if (!size) return undefined;
  const scale = Math.min(2, 1600 / Math.max(Number(size[1]), Number(size[2]))); // sharp on a phone, and far below the size limit of one file
  try {
    const img = new Image(); img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`; await img.decode();
    const canvas = document.createElement('canvas'); canvas.width = Math.round(Number(size[1]) * scale); canvas.height = Math.round(Number(size[2]) * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    return blob ? new File([blob], `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'design'}.png`, { type: 'image/png' }) : undefined;
  } catch { return undefined; } // the card still opens the canvas; it only has no picture
}

const READABLE = /^text\/|^application\/json$/;
async function ready(items: readonly ShareItem[], config: DaemonConfig): Promise<{ things: SharedThing[]; files: AttachmentMeta[] }> {
  const files: AttachmentMeta[] = [], things: SharedThing[] = [];
  for (const item of items) {
    const file = item.file ?? (item.svg ? await pictureOf(item.svg, item.title) : undefined);
    let meta: AttachmentMeta | undefined;
    if (file) {
      const up = await uploadAttachment({ baseUrl: config.baseUrl, ...(config.token ? { token: config.token } : {}), file });
      if (!up.ok) throw new Error(up.reason);
      meta = up.meta; files.push(meta);
    }
    const text = item.text ?? (file && (READABLE.test(file.type) || /\.(md|txt|csv)$/i.test(file.name)) ? await file.slice(0, SHARED_TEXT_MAX * 4).text() : undefined);
    const thing = cleanShared({ ...item, text, file: meta && { id: meta.id, name: meta.filename, type: meta.mediaType, size: meta.size } });
    if (!thing) throw new Error('nothing to send');
    things.push(thing);
  }
  return { things, files };
}

export interface ShareSent { readonly place: SharePlace; readonly id: string; readonly answers: boolean }

/** Sends. A room gets the line and the cards; a chat gets a line of the person, and the AI answers there only when the person wrote one.
 *  `failed` is called when the answer in the chat could not be written (the line itself is already there). */
export async function sendShared(on: { client: DaemonClient; config: DaemonConfig }, place: SharePlace, items: readonly ShareItem[], said: string, bots: readonly string[], failed: (error: unknown) => void,
  /** The line was spoken, not typed: its answer is said aloud. */ spoken = false): Promise<ShareSent> {
  const { client, config } = on;
  const line = said.trim();
  const { things, files } = await ready(items, config);
  if (place.kind === 'room') {
    await roomsApi.share(client, place.id, line, bots, things);
    return { place, id: place.id, answers: bots.length > 0 };
  }
  const text = [saidWith(line, things), ...files.flatMap((f) => (f.path ? [`[attached] ${f.path}`] : []))].join('\n');
  let id = place.kind === 'chat' ? place.id : generateSessionId();
  if (!line) {
    await client.fetchJson(`/v1/sessions/store/${encodeURIComponent(id)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ role: 'user', content: text }) });
    window.dispatchEvent(new CustomEvent<SharedIntoChat>(SHARED_INTO_CHAT_EVENT, { detail: { sessionId: id, text } }));
    return { place, id, answers: false };
  }
  // Every file goes as a block: the computer notes from it which file belongs to this chat, and the AI may read only those.
  // The same road as the chat's own box, on a connection of its own: the answer is written there while the person goes on here.
  const userContent = await buildPromptUserContentFromAttachments(text, files, { baseUrl: config.baseUrl, token: config.token });
  const acp = client.connectAcp({ sessionId: id });
  try { id = (await acp.ready) || id; } catch (error) { acp.close(); throw error; }
  window.dispatchEvent(new CustomEvent<SharedIntoChat>(SHARED_INTO_CHAT_EVENT, { detail: { sessionId: id, text } }));
  markChatRunning(id);
  chatWasSpokenTo(id, spoken);
  const askedAt = Date.now();
  void runChatTurnAcp(acp, text, { client, sessionId: id, provider: config.provider, setSessionId: () => undefined, daemon: { baseUrl: config.baseUrl, ...(config.token ? { token: config.token } : {}) }, messages: [] },
    { ...(userContent ? { userContent } : {}), ...(spoken ? { spoken: true } : {}), ...(place.kind === 'chat' ? { projectId: place.projectId ?? null } : {}), reconnect: async () => { const next = client.connectAcp({ sessionId: id }); await next.ready; return next; } })
    .then(({ message }) => { if (spoken) void answerSpoken(id, message, askedAt); }, (error: unknown) => { if (spoken) void answerSpoken(id, null, askedAt); failed(error); }).finally(() => { acp.close(); markChatDone(id); });
  return { place, id, answers: true };
}
