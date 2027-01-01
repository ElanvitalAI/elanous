// SAVED-THINGS — the one way into 갈무리 (Saved) from any screen: saveThing(…). Nothing asks a question; the page is read afterwards.
import { toast } from 'sonner';
import type { DaemonConfig } from './daemon-config';
import { stageShared } from './stage-shared';
import type { Words } from './screen-words';
import type { SavedPiece, SavedThing } from '../../../../src/saved/types';

export type { SavedPiece, SavedThing } from '../../../../src/saved/types';
export interface SavedList { things: SavedThing[]; total: number; kinds: Record<string, number>; tags: { tag: string; count: number }[]; away: number; space: { things: number; bytes: number }; choices: { summary: boolean; /** Voice memos become words by themselves. */ words: boolean } }
export interface SaveInput { address?: string; text?: string; quote?: string; title?: string; file?: File; /** Drawn by hand here. */ drawn?: boolean; /** How long a sound is. */ seconds?: number; /** Which door: page, key, chat, browser, share. */ door: string }
export interface SaveDetail { address?: string; text?: string; quote?: string; title?: string; door?: string; reply?: (said: 'saved' | 'again' | 'not-saved') => void }
export type SavedConfig = Pick<DaemonConfig, 'baseUrl' | 'token'>;
export type Fetcher = (url: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>;

export const SAVED_HREF = '/saved';
/** A screen (or the desktop's browser) hands one thing over: `new CustomEvent(SAVE_EVENT, { detail: SaveDetail, cancelable: true })`. */
export const SAVE_EVENT = 'elanous:save';
/** Opens the small window of the key ⌘⇧K. */
/** `detail`: how it opens. */
export type CaptureWay = 'write' | 'sketch' | 'voice';
export const CAPTURE_EVENT = 'elanous:capture-idea';
export const SAVED_CHANGED = 'elanous:saved-changed';

/** This Elanous keeps nothing for this person (a server of many members): the caller may take its older way. */
export class SavedNotHere extends Error {}
export class SavedProblem extends Error { constructor(readonly why: string) { super(why); } }

export const savedUrl = (config: SavedConfig, path: string): URL => new URL(`/v1/saved${path}`, config.baseUrl || window.location.origin);
export const savedKey = (config: SavedConfig): Record<string, string> => (config.token ? { authorization: `Bearer ${config.token}` } : {});
export async function savedCall<T>(config: SavedConfig, path: string, init: RequestInit = {}, fetcher: Fetcher = fetch): Promise<T> {
  const answer = await fetcher(savedUrl(config, path), { ...init, headers: { ...savedKey(config), ...(init.headers as Record<string, string> ?? {}) } });
  if ([401, 403, 503].includes(answer.status) || (answer.status === 404 && path === '')) throw new SavedNotHere(String(answer.status));
  const body = await answer.json().catch(() => ({})) as T & { error?: string };
  if (!answer.ok) throw new SavedProblem(body.error ?? String(answer.status));
  return body;
}
/** The first `many` things of a list. The server hands out 200 at a time; one that moved between two pages is shown once. */
export async function savedList(config: SavedConfig, ask: Record<string, string>, many: number, fetcher?: Fetcher): Promise<SavedList> {
  const page = (offset: number): Promise<SavedList> => savedCall<SavedList>(config, `?${new URLSearchParams({ ...ask, offset: String(offset), limit: String(Math.min(200, many - offset)) })}`, {}, fetcher);
  const list = await page(0), things = new Map(list.things.map((one) => [one.id, one]));
  for (let at = 200; at < Math.min(many, list.total); at += 200) for (const one of (await page(at)).things) things.set(one.id, one);
  return { ...list, things: [...things.values()] };
}
const asJson = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export const savedPost = <T,>(config: SavedConfig, path: string, body: unknown, fetcher?: Fetcher): Promise<T> => savedCall<T>(config, path, asJson(body), fetcher);

/** A phone may hand a sound over without saying what it is; its name says it. */
export const isSound = (file: File): boolean => /^audio\//.test(file.type) || (!file.type && /\.(?:m4a|mp3|wav|ogg)$/i.test(file.name));

/** One press → kept. The same thing again is the same thing, on top. */
export async function saveThing(config: SavedConfig, input: SaveInput, fetcher?: Fetcher): Promise<{ thing: SavedThing; again: boolean }> {
  const { file, drawn, seconds, ...rest } = input;
  type Done = { thing: SavedThing; again: boolean };
  let done: Done;
  if (file && /^image\//.test(file.type)) {
    // A pasted picture is always called «image.png»; that is no name.
    const said = new URLSearchParams({ name: drawn ? input.title ?? '' : /^image\.\w+$/.test(file.name) ? '' : file.name, ...(drawn ? { drawn: '1' } : {}), door: input.door, ...(input.text ? { text: input.text } : {}) });
    done = await savedCall<Done>(config, `/picture?${said}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }, fetcher);
  } else if (file && isSound(file)) {
    const said = new URLSearchParams({ name: input.title ?? file.name, door: input.door, ...(seconds ? { seconds: String(seconds) } : {}), ...(input.text ? { text: input.text } : {}) });
    done = await savedCall<Done>(config, `/sound?${said}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }, fetcher);
  } else done = await savedCall<Done>(config, '', asJson(file ? { text: await file.text(), title: file.name.replace(/\.(?:md|txt|markdown)$/i, ''), door: input.door } : rest), fetcher);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SAVED_CHANGED));
  return done;
}

type Folder = readonly { name: string; path: string; file: File }[];
/** A folder of notes comes in. A note that shows a picture or plays a sound of the folder brings it along; other pictures come in by themselves. */
export async function bringFolder(config: SavedConfig, given: readonly File[], fetcher?: Fetcher): Promise<{ came: number; same: number }> {
  const all: Folder = given.map((file) => ({ file, name: file.name, path: (file.webkitRelativePath || file.name).normalize('NFC') })).filter((one) => !one.path.split('/').some((part) => part.startsWith('.')));
  const pictures = all.filter((one) => /\.(?:png|jpe?g|webp|gif|wav|m4a|mp3|ogg|webm)$/i.test(one.name)), used = new Set<File>();
  let came = 0, same = 0, plain: { name: string; text: string }[] = [];
  const count = (done: { came: number; same: number }): void => { came += done.came; same += done.same; };
  const send = async (): Promise<void> => { if (plain.length) count(await savedCall(config, '/import', asJson({ files: plain }), fetcher)); plain = []; };
  for (const one of all) if (/\.(?:md|markdown)$/i.test(one.name) && one.file.size < 1_000_000) {
    const text = await one.file.text(), shows = /!\[\[((?:사진|손그림|음성|pictures)\/[^\]|]+)/.exec(text.normalize('NFC').slice(0, 30_000))?.[1];
    const picture = shows && /^---\r?\n[\s\S]*?^kind: /m.test(text) ? pictures.find((other) => other.path === shows || other.path.endsWith(`/${shows}`)) : undefined;
    if (!picture) { plain.push({ name: one.name, text }); if (plain.length === 50) await send(); continue; }
    used.add(picture.file);
    const form = new FormData(); form.set('name', one.name); form.set('text', text); form.set('file', picture.file);
    count(await savedCall(config, '/import', { method: 'POST', body: form }, fetcher));
  }
  await send();
  // `pictures/` holds the pictures of kept pages; without its page such a picture says nothing.
  for (const one of pictures) if (!used.has(one.file) && !/(?:^|\/)pictures\//.test(one.path) && /\.(?:png|jpe?g|webp|gif)$/i.test(one.name)) count((await saveThing(config, { file: one.file.type ? one.file : new File([one.file], one.name, { type: `image/${one.name.split('.').pop()!.toLowerCase().replace('jpg', 'jpeg')}` }), door: 'files' }, fetcher)).again ? { came: 0, same: 1 } : { came: 1, same: 0 });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SAVED_CHANGED));
  return { came, same };
}

export const problemWords = (error: unknown): string => {
  if (error instanceof SavedNotHere) return 'Saved is not on this server yet. It keeps things on your own computer.';
  const why = error instanceof SavedProblem ? error.why : '';
  return why === 'too-big' ? 'This is too big to keep. A picture can be 20 MB, a sound 50 MB.' : why === 'not-a-picture' || why === 'not-a-sound' ? 'Only words, pictures and sounds can be kept here for now.'
    : why === 'no-room' ? 'There is no room left on this computer.' : why === 'changed-elsewhere' ? 'It was changed in another window. Open it again.' : 'It could not be kept. Try again.';
};

/** The short line after a save, the same everywhere. */
export function sayKept(done: { thing: SavedThing; again: boolean }, words: Words, open: (href: string) => void): void {
  toast.success(words(done.again ? 'It was here already. It is on top now.' : 'Kept in Saved'), { id: 'saved-kept', action: { label: words('Open'), onClick: () => open(`${SAVED_HREF}?id=${done.thing.id}`) } });
}

/** So many can go to one chat; the page says so before it opens one. */
export const ASK_AT_ONCE = 10;
/** «Ask with this»: the things go to a chat as attached files, marked as material on top. */
export async function askWith(config: SavedConfig, things: readonly SavedThing[]): Promise<void> {
  const files = await Promise.all(things.map(async (one) => {
    const name = one.title.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60).trim() || 'saved';
    if (one.kind !== 'picture' && one.kind !== 'sketch') return new File([(await savedCall<{ text: string }>(config, `/material?id=${one.id}`)).text], `${name}.md`, { type: 'text/markdown' });
    const answer = await fetch(savedUrl(config, `/picture?id=${one.id}`), { headers: savedKey(config) });
    if (!answer.ok) throw new SavedProblem('not-there');
    const picture = await answer.blob();
    return new File([picture], `${name}.${picture.type.split('/')[1] ?? 'png'}`, { type: picture.type });
  }));
  await stageShared(config, files);
}
export type { SavedPiece as OpenThing };
