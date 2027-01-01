// SHARE-INTO-CHAT-AND-ROOM — the one door a phone's share sheet uses: where a thing may go (GET) and putting it there (POST).
// It keeps nothing and decides nothing of its own: every step is a call to the door that is there already (chats, rooms, the turn of
// a chat), with the caller's own credential, so a person can do here only what they can do there. The rules of a shared thing (keys
// out of an address, quoted material) are the same as in the app: shared-thing.ts.
import { readVCard } from './read-vcard.js';
import { readIcs } from './read-ics.js';
import { cleanShared } from './shared-thing.js';
import { forShared, readActions } from '../actions/list.js';
import { SHARED_KINDS } from './shared-thing.js';
import { randomUUID } from 'node:crypto';
import { redactSecretText } from '../debug/secret-redaction.js';
import { quickHand } from '../actions/quick-hands.js';
import { debug } from '../debug/log.js';
import { cleanSharedList, saidWith, withoutSecrets, type SharedThing } from './shared-thing.js';
import { nexusRootDir } from '../nexus/paths.js';
import { policiesDir } from '../kit/ops-values/reader.js';
import { join } from 'node:path';
import { cleanSaid, readSaidPolicy } from '../quick/said.js';
import { SaidStore } from '../nexus/api/quick-said.js';

export const SHARE_PATH = '/v1/share';
/** Another door of this server, called with the credential of the person who asked. A file goes as its bytes. */
export type Inside = (path: string, body?: unknown, how?: { readonly rings: boolean }) => Promise<Response>;
export interface ShareDoors {
  readonly inside: Inside;
  /** Will the phone that asks be told when the answer is there? Null = no. */
  readonly rings?: () => Promise<{ readonly night: boolean } | null>;
  /** The file of an attachment on this computer, or null. */
  readonly filePath: (id: string) => string | null;
  /** A chat of the computer's own work, not of the person. */
  readonly operational: (chat: { readonly id: string; readonly title: string; readonly preview: string }) => boolean;
}

const say = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const KEY = /^[A-Za-z0-9-]{8,80}$/;
const PLACES = 30, REMEMBERED = 500; // not-policy: how many rows a share sheet can show, and how many answers are kept for a phone that asks again

type Said = { readonly status: number; readonly body: Record<string, unknown> };
/** What was already done, by the number the phone gave it. A phone that lost the answer asks again and gets the same one. */
const done = new Map<string, Promise<Said>>();

async function places({ inside, operational }: ShareDoors): Promise<Response> {
  const read = async (path: string): Promise<Record<string, any> | null> => {
    try { const res = await inside(path); if (res.ok) return await res.json() as Record<string, any>; debug.log('share.door', 'read-refused', { path, status: res.status }); } catch { debug.log('share.door', 'read-failed', { path }); }
    return null;
  };
  const [chats, rooms, catalog, bots] = await Promise.all([read('/v1/sessions/store?limit=60'), read('/v1/rooms'), read('/v1/rooms/agents'), read('/v1/personas')]);
  const names = new Map<string, string>();
  for (const a of catalog?.agents ?? []) names.set(a.address, a.label);
  for (const p of bots?.personas ?? []) names.set(`bot:${p.personaId}`, p.displayName);
  const me = rooms?.me?.address;
  const actions = fittingActions();
  return say(200, {
    actions: Object.fromEntries(SHARED_KINDS.map((kind) => [kind, actions.filter((a) => a.takes!.includes(kind)).slice(0, 4).map(({ id, title }) => ({ id, title }))])), // not-policy: at most four offers per kind
    chats: (chats?.sessions ?? []).filter((c: any) => !operational({ id: c.id, title: c.title ?? '', preview: c.preview ?? '' })).slice(0, PLACES)
      .map((c: any) => ({ id: c.id, title: String(c.title || c.preview || '').slice(0, 120), at: c.updatedAt })),
    rooms: [...(rooms?.rooms ?? [])].sort((a: any, b: any) => b.lastAt - a.lastAt).slice(0, PLACES).map((r: any) => ({
      id: r.id, title: r.title,
      people: r.members.filter((m: any) => m.address !== me).map((m: any) => m.name ?? String(m.address).replace(/^human:/, '')),
      bots: r.agents.map((address: string) => ({ address, name: names.get(address) ?? address.replace(/^[a-z]+:/, '') })),
    })),
    missing: [...(chats ? [] : ['chats']), ...(rooms ? [] : ['rooms'])],
  });
}

function fittingActions() {
  return readActions().actions.filter(forShared).sort((a, b) => a.order! - b.order!);
}

/** The turn is started and left: the answer is written in the chat while the phone goes on. */
async function begun(res: Response): Promise<Said | null> {
  if (!res.ok || !res.body) return { status: res.ok ? 502 : res.status, body: { error: 'chat-refused' } };
  const reader = res.body.getReader(), words = new TextDecoder();
  let text = '';
  try {
    while (!/^event: (?:turn-begin|error)$/m.test(text)) {
      const { value, done: over } = await reader.read();
      if (over) break;
      text += words.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => undefined); }
  if (/^event: turn-begin$/m.test(text)) return null;
  return text.includes('turn_busy') ? { status: 409, body: { error: 'busy' } } : { status: 502, body: { error: 'chat-refused' } };
}

/** 갈무리 (SAVED-THINGS): for oneself, no chat. It knows the same thing again by itself. */
async function keep({ inside, filePath }: ShareDoors, things: readonly SharedThing[], sent: Record<string, unknown>): Promise<Said> {
  const words = (t: SharedThing): boolean => /^text\//.test(t.file?.type ?? '') || /\.(?:txt|md)$/i.test(t.file?.name ?? '');
  const sound = (t: SharedThing): boolean => /^audio\//.test(t.file?.type ?? '');
  if (things.some((t) => t.file && t.kind !== 'picture' && !words(t) && !sound(t))) return { status: 415, body: { error: 'not-keepable' } };
  // What is new in 갈무리 by this press, so that the phone can take exactly that out again. What was there already is not named.
  const kept: string[] = [];
  // A sound first: an Elanous whose Saved does not know sounds says so before anything else is kept.
  for (const thing of [...things.filter(sound), ...things.filter((t) => !sound(t))]) {
    const path = thing.file ? filePath(thing.file.id) : null, file = path ? Bun.file(path) : null;
    const res = file && (thing.kind === 'picture' || sound(thing))
      ? await inside(`/v1/saved/${sound(thing) ? 'sound' : 'picture'}?${new URLSearchParams({ name: thing.file!.name, door: 'share' })}`, file)
      : await inside('/v1/saved', { ...(thing.url ? { address: thing.url, ...(thing.text ? { quote: thing.text } : {}) } : { text: file ? await file.text() : thing.text ?? '' }), title: thing.title, door: 'share' });
    if (!res.ok) return sound(thing) && [400, 404, 415].includes(res.status) ? { status: 415, body: { error: 'not-keepable' } } : { status: res.status, body: { error: 'saved-refused' } };
    const one = await res.json().catch(() => null) as { again?: unknown; thing?: { id?: unknown } } | null;
    if (one?.again === false && typeof one.thing?.id === 'string') kept.push(one.thing.id);
  }
  return { status: 200, body: { ...sent, id: 'saved', answers: false, ...(kept.length ? { kept } : {}) } };
}

async function put(doors: ShareDoors, to: { kind: string; id: string }, said: string, things: readonly SharedThing[], bots: readonly string[], keysOut: boolean, alsoKeep: boolean, ring: boolean): Promise<Said> {
  const { inside } = doors, sent = { ok: true, ...(keysOut ? { keysOut } : {}) };
  if (to.kind === 'saved') return keep(doors, things, sent);
  // Both in one press. Saved first: it takes the same thing twice as one, so a second try after a refusal below is safe.
  if (alsoKeep) { const kept = await keep(doors, things, sent); if (kept.status !== 200) return kept; }
  if (to.kind === 'room') {
    const res = await inside(`/v1/rooms/${encodeURIComponent(to.id)}/messages`, { body: said, shared: things, ...(bots.length ? { to: bots } : {}) });
    if (res.ok) return { status: 200, body: { ...sent, id: to.id, answers: bots.length > 0 } };
    // The room says why in one short code (`refused-dup`: the very same thing stands there already).
    const why = (await res.json().catch(() => null) as { error?: unknown } | null)?.error;
    return { status: res.status, body: { error: 'room-refused', ...(typeof why === 'string' && /^[a-z-]{1,40}$/.test(why) ? { why } : {}) } };
  }
  const id = to.kind === 'chat' ? to.id : randomUUID();
  const files = things.flatMap((thing) => { const path = thing.file ? doors.filePath(thing.file.id) : null; return thing.file && path ? [{ ...thing.file, path }] : []; });
  const text = [saidWith(said, things), ...files.map((f) => `[attached] ${f.path}`)].join('\n');
  if (!said) {
    const res = await inside(`/v1/sessions/store/${encodeURIComponent(id)}/messages`, { role: 'user', content: text });
    // `asks`: words alone may follow in this chat, so the sheet may offer its questions there.
    return res.ok ? { status: 200, body: { ...sent, id, answers: false, asks: true } } : { status: res.status, body: { error: 'chat-refused' } };
  }
  const blocks = await Promise.all(files.map(async (f) => {
    if (!f.type.startsWith('image/')) return { type: 'resource_link', uri: `file://${f.path.split('/').map(encodeURIComponent).join('/')}`, mimeType: f.type, name: f.name };
    const res = await inside(`/v1/attachments/${f.id}`);
    return res.ok ? { type: 'image', mimeType: f.type, data: Buffer.from(await res.arrayBuffer()).toString('base64') } : { type: 'text', text: `[image: ${f.name} could not be read]` };
  }));
  // Whether the phone rings later is an extra: when that cannot be read, the question is asked all the same and no ring is promised.
  const rings = ring ? await doors.rings?.().catch(() => { debug.log('share.door', 'rings-unread', {}, { level: 'warn' }); return null; }) ?? null : null;
  const refused = await begun(await inside('/v1/prompt/stream', { sessionId: id, userText: text, ...(blocks.length ? { userContent: [{ type: 'text', text }, ...blocks] } : {}) }, { rings: rings !== null }));
  return refused ?? { status: 200, body: { ...sent, id, answers: true, ...(rings ? { rings: true, ...(rings.night ? { night: true } : {}) } : {}) } };
}

export async function handleShare(request: Request, doors: ShareDoors): Promise<Response> {
  if (request.method === 'GET') return places(doors);
  if (request.method !== 'POST') return say(405, { error: 'method-not-allowed' });
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const to = body?.to as { kind?: unknown; id?: unknown } | undefined;
  const place = to && (to.kind === 'new' || to.kind === 'saved' ? { kind: to.kind, id: '' } : (to.kind === 'chat' || to.kind === 'room' || to.kind === 'action') && typeof to.id === 'string' && /^[\w.:-]{1,200}$/.test(to.id) && !to.id.includes('..') ? { kind: to.kind, id: to.id } : null);
  // A question after something that was put there before: words alone, only into that chat.
  const wordsOnly = place?.kind === 'chat' && Array.isArray(body?.things) && !body.things.length && typeof body.said === 'string' && !!body.said.trim() && body.keep !== true;
  let things = wordsOnly ? [] : cleanSharedList(body?.things);
  if (!body || !place || !things || typeof body.key !== 'string' || !KEY.test(body.key)) return say(400, { error: 'bad-share' });
  let sentence = typeof body.said === 'string' ? body.said.trim() : '';
  if (place.kind === 'action') {
    const action = fittingActions().find((a) => a.id === place.id);
    if (!action) return say(404, { error: 'action-gone' });
    if (!things.every((thing) => action.takes!.includes(thing.kind))) return say(400, { error: 'action-does-not-fit' });
    if ('do' in action.run && (action.run.do === 'texts.add' || action.run.do === 'clipboard.put')) {
      // Check the original before cleanShared redacts it; never keep a redacted substitute.
      const original = body.things as { text?: unknown }[];
      if (original.length !== 1 || typeof original[0]?.text !== 'string' || !original[0].text.trim()) return say(400, { error: 'needs-text' });
      if (redactSecretText(original[0].text) !== original[0].text) return say(400, { error: 'secret' });
      if (things[0]?.text !== original[0].text) return say(400, { error: 'invalid' });
    } else {
      sentence = action.sentence![/^\s*en\b/i.test(request.headers.get('accept-language') ?? '') ? 'en' : 'ko'];
    }
  }
  if (body.spoken === true && place.kind !== 'action') {
    try {
      const store = new SaidStore(nexusRootDir());
      let words;
      try { words = store.list(); } finally { store.close(); }
      const policy = readSaidPolicy(join(policiesDir(), 'said-words.yaml'));
      if (sentence) sentence = cleanSaid(sentence, words, policy);
      // The say sheet puts its utterance in a text thing when saving rather than in `said`.
      if (place.kind === 'saved') things = things.map(thing => thing.kind === 'text' && thing.text
        ? { ...thing, text: cleanSaid(thing.text, words, policy) } : thing);
    } catch { return say(503, { error: 'said-unavailable' }); }
  }
  // A file the computer does not have (any more) is said, not passed over: the card would point at nothing.
  if (things.some((thing) => thing.file && !doors.filePath(thing.file.id))) return say(409, { error: 'file-gone' });
  // Read only bounded local attachments, never network addresses. Failed reads remain files.
  things = await Promise.all(things.map(async (thing) => {
    if (thing.kind !== 'file' || !thing.file || !/\.(?:vcf|ics)$/i.test(thing.file.name)) return thing;
    const path = doors.filePath(thing.file.id);
    if (!path) return thing;
    try {
      const file = Bun.file(path);
      // not-policy: bound memory used to read one shared contact or calendar.
      if (file.size > 1024 * 1024) return thing;
      const raw = await file.text();
      if (/\.vcf$/i.test(thing.file.name)) {
        const person = readVCard(raw);
        if (!person) return thing;
        const text = [...person.phones.map((p) => `Phone: ${p}`), ...person.mails.map((m) => `Email: ${m}`)].join('\n');
        return cleanShared({ kind: 'person', title: person.name, text }) ?? thing;
      }
      const event = readIcs(raw);
      if (!event) return thing;
      const at = (t: { value: string; timeZone?: string }) => {
        const value = t.value.replace(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/, (_, y, m, d, h, minute, second, z) => `${y}-${m}-${d}${h ? ` ${h}:${minute}:${second}${z ?? ''}` : ''}`);
        return `${value}${t.timeZone ? ` (${t.timeZone})` : ''}`;
      };
      const text = [`Start: ${at(event.start)}`, ...(event.end ? [`End: ${at(event.end)}`] : []), ...(event.place ? [`Location: ${event.place}`] : []), `Events: ${event.eventCount}`].join('\n');
      return cleanShared({ kind: 'date', title: event.title, text }) ?? thing;
    } catch { return thing; }
  }));
  const keysOut = (body.things as { url?: unknown }[]).some((thing) => typeof thing.url === 'string' && (withoutSecrets(thing.url)?.removed ?? 0) > 0);
  const bots = Array.isArray(body.bots) ? body.bots.filter((b): b is string => typeof b === 'string') : [];
  const key = body.key;
  let answer = done.get(key);
  if (!answer) {
    answer = place.kind === 'action' && (place.id === 'texts.add' || place.id === 'clipboard.put')
      ? quickHand(place.id, things[0]!.text!)
      : put(doors, place, sentence, things, bots, keysOut, place.kind !== 'action' && body.keep === true, body.ring === true);
    done.set(key, answer);
    if (done.size > REMEMBERED) done.delete(done.keys().next().value!);
  }
  try {
    const { status, body: words } = await answer;
    if (status !== 200) done.delete(key);
    return say(status, words);
  } catch { done.delete(key); debug.log('share.door', 'put-failed', { place: place.kind }); return say(502, { error: 'not-sent' }); }
}
