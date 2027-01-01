import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_LINK_PATH, appLinkDoor } from './app-link.js';
import { DESIGN_LINK_PATH, designLinkDoor, endDesignLink, makeDesignLink } from './design-link.js';

const dirs: string[] = [];
afterEach(() => { for (const one of dirs.splice(0)) rmSync(one, { recursive: true, force: true }); });
const at = (path: string, cookie?: string, init: RequestInit = {}): Request => new Request(`https://hq.example.ts.net${path}`, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string>) } });

async function opened() {
  const dir = mkdtempSync(join(tmpdir(), 'app-link-'));
  dirs.push(dir);
  const made = makeDesignLink({ folder: '', app: 'listen' }, dir);
  const reached: string[] = [];
  const door = { trusted: true, dir, apps: async (req: Request) => { reached.push(`${req.method} ${new URL(req.url).pathname}`); return new Response('ok'); } };
  const first = (await appLinkDoor(at(`${APP_LINK_PATH}${made.key}`), door))!;
  return { dir, made, door, reached, first, cookie: first.headers.get('set-cookie')!.split(';')[0]! };
}

test('a link opens its one app and what that app may ask, nothing else', async () => {
  const { door, reached, first, cookie } = await opened();
  expect(first.status).toBe(303);
  expect(first.headers.get('location')).toBe('/app/apps/run/?app=listen');
  expect(first.headers.get('set-cookie')).toContain('Path=/v1/instant-apps/listen;');
  expect(first.headers.get('set-cookie')).toContain('HttpOnly; SameSite=Strict; Secure');
  expect((await appLinkDoor(at('/v1/instant-apps/listen', cookie), door))!.status).toBe(200);
  expect((await appLinkDoor(at('/v1/instant-apps/listen/translate', cookie, { method: 'POST', body: '{}' }), door))!.status).toBe(200);
  expect(reached).toEqual(['GET /v1/instant-apps/listen', 'POST /v1/instant-apps/listen/translate']);
  for (const [method, path] of [['GET', '/v1/instant-apps/other'], ['POST', '/v1/instant-apps/listen/link'], ['POST', '/v1/instant-apps/listen/unlink'], ['POST', '/v1/instant-apps/listen/put-away'], ['POST', '/v1/instant-apps/listen/use'], ['POST', '/v1/instant-apps/listen']] as const)
    expect((await appLinkDoor(at(path, cookie, { method }), door))!.status).toBe(403);
  for (const path of ['/v1/instant-apps', '/v1/chat', '/v1/design/boards', '/v1/voice/transcribe']) expect(await appLinkDoor(at(path, cookie), door)).toBeUndefined();
  expect(reached).toHaveLength(2);
});

test('outside the private network, from another site, after its end or without the cookie nothing opens', async () => {
  const { dir, made, door, cookie } = await opened();
  const app = '/v1/instant-apps/listen';
  expect((await appLinkDoor(at(`${APP_LINK_PATH}${made.key}`), { ...door, trusted: false }))!.status).toBe(404);
  expect(await appLinkDoor(at(app, cookie), { ...door, trusted: false })).toBeUndefined();
  expect((await appLinkDoor(at(app, cookie, { headers: { 'sec-fetch-site': 'cross-site' } }), door))!.status).toBe(403);
  expect(await appLinkDoor(at(app), door)).toBeUndefined();
  endDesignLink(made.id, dir);
  expect(await appLinkDoor(at(app, cookie), door)).toBeUndefined();
  expect((await appLinkDoor(at(`${APP_LINK_PATH}${made.key}`), door))!.status).toBe(410);
});

test('an app link opens no drawing board and a design link no app', async () => {
  const { dir, made, door } = await opened();
  const boards = { trusted: true, dir, boards: () => new Response('boards') };
  expect((await designLinkDoor(at(`${DESIGN_LINK_PATH}${made.key}`), boards))!.status).toBe(410);
  expect(await designLinkDoor(at('/v1/design/boards', `elanous_design_link=${made.key}`), boards)).toBeUndefined();
  const design = makeDesignLink({ folder: '/drawings' }, dir);
  expect((await appLinkDoor(at(`${APP_LINK_PATH}${design.key}`), door))!.status).toBe(410);
  expect(await appLinkDoor(at('/v1/instant-apps/listen', `elanous_app_link=${design.key}`), door)).toBeUndefined();
});

test('an icon on the home screen starts with the link, under the name of the app', async () => {
  const { made, door, cookie } = await opened();
  const apps = async () => Response.json({ app: { title: '듣고 뜻 알려 주기' } });
  const res = (await appLinkDoor(at('/v1/instant-apps/listen/manifest', cookie), { ...door, apps }))!;
  expect(await res.json()).toMatchObject({ name: '듣고 뜻 알려 주기', display: 'standalone', start_url: `${APP_LINK_PATH}${made.key}` });
  expect(await appLinkDoor(at('/v1/instant-apps/listen/manifest'), { ...door, apps })).toBeUndefined();
});
