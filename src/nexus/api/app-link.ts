// INSTANT-APP-LINK (CEO 12-28, card D-20261228-06 «yes, by a link»: an app made in the chat, usable on a phone at once).
// A link opens ONE instant app and what that app may ask (words, translation, voice); no other app, no chat, no terminal, no file, no owner key,
// and the app cannot be changed or put away with it. Same private network, same kind of key and same end as a design link (design-link.ts).
import { appLinkGrade, cameOverPrivateNetwork, openedBy, said } from './design-link.js';

const closed = () => new Response('<!doctype html><meta charset="utf-8"><p>닫혔습니다. 새 링크를 받아 주세요.</p>', { status: 410, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });

export { cameOverPrivateNetwork };
export const APP_LINK_PATH = '/app-link/';
const APPS = '/v1/instant-apps', COOKIE = 'elanous_app_link';
const ACTS = new Set(['hear', 'translate', 'ask', 'speak', 'allow']);

export interface AppLinkDoor {
  /** A device of the private network, already checked by the server (or this computer itself). */
  readonly trusted: boolean;
  readonly apps: (req: Request) => Promise<Response>;
  readonly dir?: string;
}

/** undefined: this request has nothing to do with an app link and goes on to the other doors. */
export async function appLinkDoor(req: Request, door: AppLinkDoor): Promise<Response | undefined> {
  const url = new URL(req.url), { pathname } = url;
  if (pathname.startsWith(APP_LINK_PATH)) {
    if (!door.trusted) return said(404, 'not-found');
    if (req.method !== 'GET') return said(405, 'method-not-allowed');
    const key = pathname.slice(APP_LINK_PATH.length).replace(/\/$/u, ''), link = openedBy(key, door.dir);
    if (!link?.app) return closed();
    try { if (appLinkGrade(link.app, door.dir) !== 'link') return closed(); } catch { return closed(); }
    const left = Math.max(1, Math.floor((Date.parse(link.expiresAt) - Date.now()) / 1000));
    const secure = req.headers.get('x-forwarded-proto') === 'https' || url.protocol === 'https:' ? '; Secure' : '';
    return new Response(null, { status: 303, headers: { location: `/app/apps/run/?app=${encodeURIComponent(link.app)}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'set-cookie': `${COOKIE}=${key}; Path=${APPS}/${link.app}; Max-Age=${left}; HttpOnly; SameSite=Strict${secure}` } });
  }
  if (!pathname.startsWith(`${APPS}/`)) return undefined;
  const key = new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`, 'u').exec(req.headers.get('cookie') ?? '')?.[1];
  if (!key || req.headers.has('authorization')) return undefined; // the owner's own key says more than a link
  const link = door.trusted ? openedBy(key, door.dir) : null;
  if (!link?.app) return undefined;
  try { if (appLinkGrade(link.app, door.dir) !== 'link') return closed(); } catch { return closed(); }
  // The page of this very address only: another site cannot use the cookie of the person's browser.
  const site = req.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin') return said(403, 'other-site');
  const [slug, act, ...more] = pathname.slice(APPS.length + 1).split('/');
  if (slug !== link.app || more.length) return said(403, 'not-in-this-link');
  if (req.method === 'GET' && act === 'manifest') {
    // An icon on the home screen starts without the cookies of the browser: it starts with the link.
    const app = await door.apps(new Request(new URL(`${APPS}/${link.app}`, url)));
    const title = app.ok ? ((await app.json()) as { app: { title: string } }).app.title : link.app;
    return new Response(JSON.stringify({ name: title, short_name: title, display: 'standalone', start_url: `${APP_LINK_PATH}${key}`, scope: '/', background_color: '#ffffff',
      icons: [{ src: '/app/icons/elanous-180.png', sizes: '180x180', type: 'image/png' }] }), { headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-store' } });
  }
  if (
    !(req.method === 'GET' && (!act || act === 'comments')) &&
    !(req.method === 'POST' && act && (ACTS.has(act) || act === 'comments'))
  ) return said(403, 'not-in-this-link');
  if (act === 'comments' && req.method === 'POST' && link.look) return said(403, 'look-only');
  const headers = new Headers(req.headers);
  headers.set('x-elanous-link-role', 'invited');
  const forwarded = new Request(req.url, {
    method: req.method,
    headers,
    ...(req.method === 'POST' ? { body: await req.arrayBuffer() } : {}),
  });
  return door.apps(forwarded);
}
