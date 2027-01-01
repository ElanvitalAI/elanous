// ANSWER-ON-A-NEAR-SCREEN — a picture of the chat on a screen of the house. The page draws it anew as a JPEG that fits such a screen: what goes there is what
// the person sees, without the file's own notes (place, camera).
import { readOwn } from './own-picture';

export interface NearScreen { readonly id: string; readonly name: string; readonly shared: boolean; readonly shows?: string }
export interface ScreenClient { fetchResponse(path: string, init?: RequestInit): Promise<Response> }
export type ShowState = 'shown' | 'asleep' | 'confirmation' | 'not-allowed' | 'resting';

const PATH = '/v1/house-devices', WIDE = 1920, HIGH = 1080, MOST = 690_000, KEEP_MS = 10_000; // MOST: a little under PICTURE_MOST of show-answer.ts
const TRIES = [[1, 0.86], [1, 0.7], [0.7, 0.7], [0.5, 0.6]] as const;

/** Names a picture for the button; the same picture has the same name after a reload. The key of the page is no part of it. */
export function pictureName(src: string): string {
  const address = src.startsWith('data:') ? src : src.replace(/([?&])auth=[^&]*/u, '$1');
  let a = 5381, b = 52711;
  for (let n = 0; n < address.length; n++) { const c = address.charCodeAt(n); a = Math.imul(a, 33) ^ c; b = Math.imul(b, 31) + c; }
  const hex = (n: number): string => (n >>> 0).toString(16);
  return ['p', hex(a), hex(b), hex(address.length)].join('');
}

const kept = new WeakMap<ScreenClient, { at: number; asked: Promise<readonly NearScreen[]> }>();
/** The screens joined and awake now. Many pictures on one page ask once. No right, no door, no screen: none. */
export function nearScreens(client: ScreenClient, fresh = false): Promise<readonly NearScreen[]> {
  const was = kept.get(client);
  if (was && !fresh && Date.now() - was.at < KEEP_MS) return was.asked;
  const asked = Promise.resolve().then(() => client.fetchResponse(`${PATH}/screens`, { method: 'GET' }))
    .then(async (r) => { const body = r.ok ? await r.json() as { screens?: unknown } : {}; return Array.isArray(body.screens) ? body.screens as NearScreen[] : []; })
    .catch(() => []);
  kept.set(client, { at: Date.now(), asked });
  return asked;
}

/** The picture as one JPEG on `ground`, small enough for one message to a screen. */
export async function asJpeg(src: string, ground = '#ffffff'): Promise<string> {
  const plain = src.startsWith('data:') || src.startsWith('blob:');
  const url = plain ? src : URL.createObjectURL(await readOwn(src).then((r) => { if (!r.ok) throw new Error('not read'); return r.blob(); }));
  try {
    const image = new Image(); image.src = url; await image.decode();
    const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('no size');
    // Lines and letters of a small vector picture stay sharp when it is drawn at the size of the screen.
    const fit = Math.min(WIDE / width, HIGH / height, src.startsWith('data:image/svg') ? 4 : 1);
    for (const [size, quality] of TRIES) {
      const canvas = document.createElement('canvas'), pen = canvas.getContext('2d');
      if (!pen) break;
      canvas.width = Math.max(1, Math.round(width * fit * size)); canvas.height = Math.max(1, Math.round(height * fit * size));
      pen.fillStyle = ground; pen.fillRect(0, 0, canvas.width, canvas.height); pen.drawImage(image, 0, 0, canvas.width, canvas.height);
      const made = canvas.toDataURL('image/jpeg', quality);
      if (made.length <= MOST) return made;
    }
    throw new Error('too large');
  } finally { if (!plain) URL.revokeObjectURL(url); }
}

const send = (client: ScreenClient, body: unknown): Promise<Response> => client.fetchResponse(`${PATH}/show`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
export async function showOn(client: ScreenClient, screen: string, id: string, picture: string, confirmed: boolean): Promise<ShowState> {
  const said = await (await send(client, { screen, id, picture, confirmed })).json() as { state?: ShowState };
  return said.state ?? 'not-allowed';
}
export async function takeDown(client: ScreenClient, screen: string, id: string): Promise<void> { if (!(await send(client, { screen, id })).ok) throw new Error('not taken down'); }
