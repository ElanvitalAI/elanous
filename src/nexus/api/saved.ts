/**
 * SAVED-THINGS — `/v1/saved…`: the one door to 갈무리 on this computer, for its owner. The save answers at once; the page is read after,
 * and says honestly when it could not be read. (내부 문서 `SAVED-THINGS`)
 */
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { asMaterial, oneLine } from '../../saved/ask.js';
import { bringFile, savedFiles, savedJson, zip } from '../../saved/files.js';
import { readAddress, type ReaderDeps } from '../../saved/reader.js';
import { findIdeas, ideaBody, IDEA_THINGS, type Idea } from '../../saved/ideas.js';
import { SavedRefused, SavedStore, WAYS, type SavedAsk, type Way } from '../../saved/store.js';
import { SAVED_PATH } from './rest-route-paths.js';
import type { AddressKind } from '../../saved/address.js';

const JSON_BYTES = 8 * 1024 * 1024, PICTURE_BYTES = 20 * 1024 * 1024, SOUND_BYTES = 50 * 1024 * 1024, AT_ONCE = 3, THINK_MS = 240_000;
const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
const reply = (body: unknown, status = 200): Response => Response.json(body, { status, headers });
const STATUS: Record<SavedRefused['why'], number> = { empty: 400, 'not-a-picture': 415, 'not-a-sound': 415, 'too-big': 413, 'not-there': 404, 'changed-elsewhere': 409, 'no-room': 507 };

export interface SavedApiDeps extends ReaderDeps { dir: string; store?: SavedStore; summarize?: (prompt: string) => Promise<string>; /** Ideas out of chosen things. */ think?: (prompt: string) => Promise<string>; /** Old rows, read in once. */ takeOld?: (store: SavedStore) => number }
export type SavedApi = { store: SavedStore; handle: (req: Request) => Promise<Response>; settled: () => Promise<void> };

/** A transcript only by the person's own key for the caption service. */
async function ownTranscript(address: string): Promise<string | null> {
  if (!process.env.SUPADATA_API_KEY) return null;
  const { dispatchYoutubeTranscript } = await import('../../skills/tools/youtube-transcript.js');
  const got = await dispatchYoutubeTranscript({ url: address, max_bytes: 200_000 });
  return got.text.trim() || null;
}

export function createSavedApi(deps: SavedApiDeps): SavedApi {
  const store = deps.store ?? new SavedStore(deps.dir), reader: ReaderDeps = { transcript: ownTranscript, ...deps };
  const line: string[] = [], busy = new Map<string, Promise<void>>();
  const summary = async (id: string): Promise<void> => {
    const one = store.piece(id); if (one.kind === 'picture' || one.kind === 'sketch' || `${one.body}${one.note}`.trim().length < 40) return;
    const said = await oneLine(one, deps.summarize, store.choice('language') === 'en' ? 'en' : 'ko'); if (said) store.summed(id, said);
  };
  const readOne = async (id: string): Promise<void> => {
    try {
      const one = store.thing(id); if (!one.address || one.state !== 'here') return;
      const got = await readAddress(one.address, one.kind as AddressKind, reader);
      store.took(id, got);
      debug.log('saved', 'read', { id, kind: one.kind, how: got.how, missing: got.missing ?? null });
      if (got.how !== 'none' && store.choice('summary') === 'on') await summary(id);
    } catch (error) { debug.log('saved', 'read-failed', { id, error: error instanceof Error ? error.message : String(error) }); }
  };
  const next = (): void => {
    while (busy.size < AT_ONCE && line.length) { const id = line.shift()!; if (busy.has(id)) continue; busy.set(id, readOne(id).finally(() => { busy.delete(id); next(); })); }
  };
  const read = (id: string): void => { if (!line.includes(id) && !busy.has(id)) { line.push(id); next(); } };
  if (deps.takeOld) { try { const count = deps.takeOld(store); if (count) debug.log('saved', 'old-scraps-taken', { count }); } catch (error) { debug.log('saved', 'old-scraps-failed', { error: String(error) }); } }
  store.waiting().forEach(read);

  /** The last cards wait on this computer, so leaving the page loses none; the next asking takes their place. */
  type Cards = { at: string; from: string[]; ideas: (Idea & { kept?: string; away?: boolean })[] };
  const cards = (): Cards | null => { try { return JSON.parse(store.choice('ideas') ?? 'null') as Cards | null; } catch { return null; } };
  let thinking: Promise<void> | null = null, stuck: 'no-answer' | null = null, tried: string[] = [];
  const named = (id: string) => { try { const { title, kind, picture, who } = store.thing(id); return [{ id, title, kind, picture, who }]; } catch { return []; } };
  const shown = () => { const now = cards(); return { making: !!thinking, problem: stuck, at: now?.at ?? null, /** While it looks, and after a miss, these are the things it was asked about: trying again asks about the same ones. */ from: (thinking || stuck ? tried : now?.from ?? []).flatMap(named), ideas: (now?.ideas ?? []).map((one, n) => ({ ...one, n, from: one.from.flatMap((source) => named(source.id).map((thing) => ({ ...thing, words: source.words }))), ...(one.kept && named(one.kept).length ? { kept: one.kept, went: store.piece(one.kept).went } : { kept: undefined }) })) }; };
  const think = (ids: readonly string[], language: 'ko' | 'en', wish: string): void => {
    const things = [...new Set(ids)].slice(0, IDEA_THINGS).flatMap((id) => { try { const one = store.piece(id); return one.state === 'here' ? [one] : []; } catch { return []; } });
    if (!things.length) throw new SavedRefused('empty');
    const start = Date.now(); let late: ReturnType<typeof setTimeout> | undefined; stuck = null; tried = things.map((one) => one.id);
    thinking = Promise.race([findIdeas(things, language, wish, deps.think), new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('no answer in time')), THINK_MS); })]) // wait-reason: the person's AI may never answer; after THINK_MS the page says so, and the timer is cleared when an answer comes
      .then((ideas) => { if (!ideas) throw new Error('not the asked form'); store.choose('ideas', JSON.stringify({ at: new Date().toISOString(), from: tried, ideas } satisfies Cards)); debug.log('saved', 'ideas', { things: things.length, ideas: ideas.length, ms: Date.now() - start }); })
      .catch((error: unknown) => { stuck = 'no-answer'; debug.log('saved', 'ideas-failed', { things: things.length, ms: Date.now() - start, error: error instanceof Error ? error.message : String(error) }); })
      .finally(() => { clearTimeout(late); thinking = null; });
  };

  const handle = async (req: Request): Promise<Response> => {
    const url = new URL(req.url), path = url.pathname.slice(SAVED_PATH.length), ask = url.searchParams;
    const said = async (): Promise<Record<string, unknown>> => {
      if (Number(req.headers.get('content-length') ?? 0) > JSON_BYTES) throw new SavedRefused('too-big');
      const text = await req.text(); if (text.length > JSON_BYTES) throw new SavedRefused('too-big');
      const body: unknown = text ? JSON.parse(text) : {}; return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};
    };
    const word = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
    const list = (value: unknown): string[] => Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string').slice(0, 5000) : [];
    try {
      if (req.method === 'GET') {
        if (path === '') {
          const want: SavedAsk = { q: ask.get('q') ?? '', kind: ask.get('kind') ?? '', tag: ask.get('tag') ?? '', sort: ask.get('sort') === 'title' ? 'title' : 'new', away: ask.get('away') === '1', since: ask.get('since') ?? '', offset: Number(ask.get('offset')) || 0, limit: Number(ask.get('limit')) || 60 };
          return reply({ ...store.list(want), choices: { summary: store.choice('summary') === 'on', words: store.choice('words') === 'on' }, again: store.openedAgain() });
        }
        if (path === '/thing') { const id = ask.get('id') ?? '', one = store.piece(id); if (ask.get('open') === '1') store.opened(id); return reply({ thing: one }); }
        if (path === '/ideas') return reply(shown());
        if (path === '/material') return reply({ text: asMaterial(store.piece(ask.get('id') ?? '')) });
        if (path === '/picture' || path === '/sound') {
          const found = path === '/sound' ? store.sound(ask.get('id') ?? '') : store.picture(ask.get('id') ?? ''); if (!found) return reply({ error: 'not-there' }, 404);
          return new Response(Bun.file(found.file), { headers: { ...headers, 'cache-control': 'private, max-age=86400', 'content-type': found.type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
        }
        if (path === '/export') {
          const ids = ask.get('ids')?.split(',').filter(Boolean) ?? store.ids(), day = new Date().toISOString().slice(0, 10), asJson = ask.get('form') === 'json';
          const bytes = asJson ? new TextEncoder().encode(savedJson(store, ids)) : zip(savedFiles(store, ids));
          return new Response(bytes as BodyInit, { headers: { ...headers, 'content-type': asJson ? 'application/json' : 'application/zip', 'content-disposition': `attachment; filename="elanous-saved-${day}.${asJson ? 'json' : 'zip'}"` } });
        }
      }
      if (req.method === 'POST') {
        if (path === '') {
          const body = await said(); const done = store.save({ address: word(body.address), text: word(body.text), quote: word(body.quote), title: word(body.title), door: word(body.door) });
          if (done.read) read(done.thing.id);
          else if (!done.again && store.choice('summary') === 'on') void summary(done.thing.id).catch(() => undefined);
          debug.log('saved', 'kept', { id: done.thing.id, kind: done.thing.kind, again: done.again });
          return reply({ thing: done.thing, again: done.again });
        }
        if (path === '/picture') {
          if (Number(req.headers.get('content-length') ?? 0) > PICTURE_BYTES) throw new SavedRefused('too-big');
          const done = store.save({ picture: { bytes: new Uint8Array(await req.arrayBuffer()), name: ask.get('name') ?? '', drawn: ask.get('drawn') === '1' }, quote: ask.get('text') ?? '', door: ask.get('door') ?? '' });
          return reply({ thing: done.thing, again: done.again });
        }
        if (path === '/sound') {
          if (Number(req.headers.get('content-length') ?? 0) > SOUND_BYTES) throw new SavedRefused('too-big');
          const done = store.save({ sound: { bytes: new Uint8Array(await req.arrayBuffer()), name: ask.get('name') ?? '', seconds: Number(ask.get('seconds')) || undefined }, quote: ask.get('text') ?? '', door: ask.get('door') ?? '' });
          debug.log('saved', 'kept', { id: done.thing.id, kind: 'sound', again: done.again, seconds: done.thing.length });
          return reply({ thing: done.thing, again: done.again });
        }
        // One note of a folder with the picture or sound it shows: both, or neither.
        if (path === '/import' && /^multipart\/form-data/i.test(req.headers.get('content-type') ?? '')) {
          if (!(Number(req.headers.get('content-length') ?? Infinity) <= SOUND_BYTES + 2 * 1024 * 1024)) throw new SavedRefused('too-big');
          const form = await req.formData(), file = form.get('file'), text = form.get('text');
          const came = typeof text === 'string' && bringFile(store, String(form.get('name') ?? ''), text, file && typeof file === 'object' ? new Uint8Array(await file.arrayBuffer()) : undefined) ? 1 : 0;
          store.waiting().forEach(read);
          return reply({ came, same: 1 - came });
        }
        const body = await said(), id = word(body.id) ?? '';
        if (path === '/ideas') { if (!thinking) think(list(body.ids), body.language === 'en' ? 'en' : 'ko', word(body.wish) ?? ''); return reply(shown()); }
        if (path === '/idea') {
          // `at` says which cards the page shows: a press on older cards changes nothing.
          const now = cards(), one = now && now.at === body.at ? now.ideas[Number(body.n)] : undefined; if (!now || !one) throw new SavedRefused('changed-elsewhere');
          if (body.act === 'keep') { if (!one.kept || !named(one.kept).length) one.kept = store.keepIdea({ title: one.title, body: ideaBody(one, body.language === 'en' ? 'en' : 'ko'), from: one.from }).id; delete one.away; }
          else if (body.act === 'away') one.away = true; else if (body.act === 'back') delete one.away; else return reply({ error: 'unknown-act' }, 400);
          store.choose('ideas', JSON.stringify(now)); return reply(shown());
        }
        if (path === '/went') {
          const way = body.way as Way, ref = word(body.ref) ?? ''; if (!WAYS.includes(way) || !/^[\w:.@-]{1,200}$/.test(ref)) return reply({ error: 'unknown-way' }, 400);
          debug.log('saved', 'went', { id, way }); return reply({ went: store.wentOut(id, way, ref, word(body.title) ?? '') });
        }
        if (path === '/change') return reply({ thing: store.change(id, { title: word(body.title), note: word(body.note), body: word(body.body), ...(Array.isArray(body.tags) ? { tags: body.tags } : {}), ...(typeof body.version === 'number' ? { version: body.version } : {}) }) });
        if (path === '/many') { const act = body.act; if (act !== 'away' && act !== 'back' && act !== 'tag' && act !== 'untag' && act !== 'remove') return reply({ error: 'unknown-act' }, 400); return reply({ count: store.many(list(body.ids), act, word(body.tag)) }); }
        if (path === '/join') return reply({ thing: store.join(id, word(body.other) ?? '', body.yes === true) });
        if (path === '/read') { const one = store.thing(id); if (one.address) { store.reread(id); read(id); } return reply({ thing: store.thing(id) }); }
        if (path === '/summary') { await summary(id); return reply({ thing: store.thing(id) }); }
        if (path === '/choices') { if (typeof body.words === 'boolean') store.choose('words', body.words ? 'on' : 'off'); if (typeof body.summary === 'boolean') store.choose('summary', body.summary ? 'on' : 'off'); if (body.language === 'en' || body.language === 'ko') store.choose('language', body.language); return reply({ choices: { summary: store.choice('summary') === 'on', words: store.choice('words') === 'on' } }); }
        if (path === '/import') {
          const files = (Array.isArray(body.files) ? body.files : []).slice(0, 500); let came = 0;
          for (const file of files) if (file && typeof file === 'object' && typeof file.name === 'string' && typeof file.text === 'string' && bringFile(store, file.name, file.text)) came += 1;
          store.waiting().forEach(read);
          return reply({ came, same: files.length - came });
        }
      }
      return reply({ error: 'not-found' }, 404);
    } catch (error) {
      if (error instanceof SavedRefused) return reply({ error: error.why }, STATUS[error.why]);
      if (error instanceof SyntaxError) return reply({ error: 'invalid-json' }, 400);
      debug.log('saved', 'failed', { path, error: error instanceof Error ? error.message : String(error) });
      return reply({ error: 'failed' }, 500);
    }
  };
  return { store, handle, settled: async () => { while (busy.size || line.length || thinking) await Promise.all([...busy.values(), thinking]); } };
}

let here: SavedApi | undefined, at = '';
/** One per running Elanous. The folder opens with the first question, not at start. Another folder (a scene begins) is another list. */
export async function savedApi(root: string): Promise<SavedApi> {
  if (!here || at !== root) {
    const { takeOldScraps } = await import('../../saved/old-scraps.js');
    at = root;
    here = createSavedApi({ dir: join(root, 'saved'), takeOld: (store) => takeOldScraps(store, root) });
  }
  return here;
}
