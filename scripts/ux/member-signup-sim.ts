/**
 * MEMBER-SIGNUP-SIM-SERVER (OP 11-17 B1 · mock first): walk the member sign-up on the real public pages without real
 * Google or the real member database.
 *
 * A headless Chrome opens https://elanous.ai as a newcomer would. Requests to the members API (https://api.elanous.ai)
 * and to Google are answered in this process by the fake member world (src/ux-sim/fake-member-oidc-world.ts):
 * production member handlers and stores in memory, Google faked at its network edge. Nothing reaches api.elanous.ai or
 * accounts.google.com, and no real account is made.
 *
 *   bun scripts/ux/member-signup-sim.ts --out <dir> [--width 375] [--port <n>]
 *
 * Without --port a free port is taken; a --port that is already listening stops the run, and before the first page
 * connection the process listening on the port must be the Chrome this run spawned (same PID) — never another browser.
 *
 * Requires a local apps/pwa/out build. Google and the model are isolated test providers.
 * The browser uses the real site, member API, relay registrar, handoff, PWA and prompt handler.
 * A site-origin key request exercises the member API, not CLI pairing.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { completedSignupReply, missingSignupSteps } from '../../src/ux-sim/member-signup-verdict';
import { launch, listeningPids, sleep } from './lib/cdp';

// The product store uses bun:sqlite. Keep the documented npx tsx entry point usable.
if (!process.versions.bun) {
  const child = spawnSync('bun', process.argv.slice(1), { stdio: 'inherit' });
  if (child.error) throw child.error;
  process.exit(child.status ?? 1);
}

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1]! : fallback;
}
const out = arg('out', '');
if (!out) throw new Error('--out is required');
const width = Number(arg('width', '375'));
// The handle the sim claims (the members API accepts ^[a-z][a-z0-9]{2,19}$, a relay DNS label).
const handle = arg('handle', 'simmember');
if (!/^[a-z][a-z0-9]{2,19}$/.test(handle)) throw new Error('invalid simulation handle');
/** A port nothing listens on right now: the OS picks one for a throwaway listener, which is closed again. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}
const asked = arg('port', '');
const port = asked ? Number(asked) : await freePort();
if (asked && listeningPids(port).length > 0) throw new Error(`port ${port} is already in use — another browser or run is attached there`);
mkdirSync(out, { recursive: true });

const SITE = 'https://elanous.ai';
const API = 'https://api.elanous.ai';
const GOOGLE_HOSTS = new Set(['accounts.google.test', 'accounts.google.com']);
const callbackUrl = new URL('/v1/members/oauth/google/callback', API);
const HOME = API + '/v1/members/home';
const CHAT = 'https://' + handle + '.elanous.app';
const prompt = '첫 메시지 확인 ' + randomBytes(5).toString('hex');
const root = mkdtempSync(join(tmpdir(), 'signup-chat-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, {
  ELANOUS_SESSION_ROOT: root, ELANOUS_STATE_DIR: root, ELANOUS_SIM_UNIVERSE: '1',
  ELANOUS_WEBCHAT_HANDOFF_HMAC_KEY: randomBytes(32).toString('hex'),
  ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: '격리된 테스트 모델의 답변입니다.',
});
const { createFakeMemberOidcWorld } = await import('../../src/ux-sim/fake-member-oidc-world');
const { createMemberWebChatRelay } = await import('../../src/ux-sim/member-webchat-relay');
const { routeBareWebChatHostRequest, routeRequest } = await import('../../src/nexus/api/http-server');
const { DaemonSessionHistory } = await import('../../src/boot/daemon-runtime');
const { createDevProxyRuntimeRef } = await import('../../src/nexus/api/admin-dev-proxy');
const relay = createMemberWebChatRelay(root);
const world = createFakeMemberOidcWorld({
  successRedirectUri: SITE + '/members/', redirectUri: callbackUrl.href, ...relay.hooks,
});
const metaApi = { history: new DaemonSessionHistory({ diskDir: root }), bearerToken: randomBytes(32).toString('hex'), toolCwd: root };
const { createNexusState } = await import('../../src/nexus/state/state');
const { TabRegistry } = await import('../../src/nexus/state/tab-registry');
const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
const registry = new TabRegistry(state);
const proxy = createDevProxyRuntimeRef();
let exchange = false;
let promptStatus = 0;
let streamReply: string | undefined;

type Step = { step: string; pass: boolean; detail: string; url: string; shot: string };
const steps: Step[] = [];
const intercepted: string[] = [];

// The browser on the port must be this run's own Chrome (PID check inside launch, before the first page connection).
const cdp = await launch({ port, timeoutMs: 6 * 60_000, width, height: width < 600 ? 812 : 900, mobile: width < 600, requireOwnPort: true });
// Paused-request events go only to the CDP session that enabled Fetch, so a second socket enables it and answers.
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
const events = new WebSocket(list.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
await new Promise((resolve) => events.addEventListener('open', resolve, { once: true }));
let eventId = 0;
const pendingEvents = new Map<number, (value: unknown) => void>();
const send = (method: string, params: object = {}) => new Promise<unknown>((resolve) => {
  const id = ++eventId; pendingEvents.set(id, resolve); events.send(JSON.stringify({ id, method, params }));
});
const fulfill = (requestId: string, response: Response, body: ArrayBuffer) => send('Fetch.fulfillRequest', {
  requestId, responseCode: response.status,
  responseHeaders: [
    ...[...response.headers.entries()].filter(([name]) => name !== 'set-cookie').map(([name, value]) => ({ name, value })),
    ...response.headers.getSetCookie().map((value) => ({ name: 'set-cookie', value })),
  ],
  body: Buffer.from(body).toString('base64'),
});

/** Answer one paused request: members API and Google in-process; everything else (the public site) goes through. */
async function route(params: { requestId: string; request: { url: string; method: string; headers: Record<string, string>; postData?: string } }): Promise<void> {
  const url = new URL(params.request.url);
  if (GOOGLE_HOSTS.has(url.hostname)) {
    // Fake Google consent: issue a code for the PKCE request, then return to the API host's own callback (the cookie
    // host stays api.elanous.ai, as in production).
    const { code, state } = world.googleWorld.authorize(url);
    const back = new URL(callbackUrl.pathname, API);
    back.searchParams.set('code', code);
    back.searchParams.set('state', state);
    intercepted.push(`google ${url.pathname} → callback`);
    await send('Fetch.fulfillRequest', { requestId: params.requestId, responseCode: 302, responseHeaders: [{ name: 'location', value: back.toString() }] });
    return;
  }
  if (url.origin === API || url.origin === CHAT) {
    const request = new Request(url, { method: params.request.method, headers: params.request.headers,
      ...(params.request.postData !== undefined ? { body: params.request.postData } : {}) });
    const response = (url.origin === API ? await world.membersApi.handle(request, 'sim')
      : await routeBareWebChatHostRequest(request, {
        pinnedHandles: relay.pins.handles, pinOwners: relay.pins.pinOwners, webChatHandoff: relay.handoffs,
        staticDir: join(import.meta.dir, '../../apps/pwa/out'),
        forwardApi: async req => await routeRequest(req, { state, registry, metaApi } as never, {} as never, null, proxy)
          ?? new Response(null, { status: 404 }),
      })) ?? new Response(null, { status: 404 });
    const body = await response.arrayBuffer();
    // Never log query strings, redirect locations, cookies, key values or prompt bodies.
    intercepted.push(`${url.origin === API ? 'api' : 'chat'} ${request.method} ${url.pathname} → ${response.status}`);
    if (url.origin === CHAT && url.pathname === '/app/chat/handoff') {
      exchange = response.status === 303 && response.headers.getSetCookie().some(c => c.startsWith('__Secure-elanous_webchat_session=wcs_'));
    }
    if (url.origin === CHAT && url.pathname === '/v1/prompt/stream' && request.method === 'POST') {
      const sent = JSON.parse(params.request.postData ?? '{}');
      if (sent.userText === prompt && request.headers.get('cookie')?.includes('__Secure-elanous_webchat_session=wcs_')) {
        promptStatus = response.status;
        if (response.headers.get('content-type')?.includes('text/event-stream')) {
          streamReply = completedSignupReply(new TextDecoder().decode(body), sent.sessionId);
        }
      }
    }
    await fulfill(params.requestId, response, body);
    return;
  }
  await send('Fetch.failRequest', { requestId: params.requestId, errorReason: 'BlockedByClient' });
}

events.addEventListener('message', (message) => {
  const m = JSON.parse(String(message.data));
  if (m.id && pendingEvents.has(m.id)) { pendingEvents.get(m.id)!(m.result); pendingEvents.delete(m.id); }
  if (m.method === 'Fetch.requestPaused') void route(m.params).catch((error) => {
    intercepted.push(`error ${new URL(m.params.request.url).pathname} ${error instanceof Error ? error.name : 'interception failure'}`);
    void send('Fetch.failRequest', { requestId: m.params.requestId, errorReason: 'Failed' });
  });
});
await send('Fetch.enable', { patterns: [{ urlPattern: 'https://*.elanous.app/*' }, { urlPattern: `${API}/*` }, { urlPattern: 'https://accounts.google.test/*' }, { urlPattern: 'https://accounts.google.com/*' }] });

type HomeFacts = { status: string; primaryHref: string; brandHref: string; cards: string[]; devices: string[]; };
const homeFacts = () => cdp.ev<HomeFacts>(`(() => {
  const hero = document.querySelector('.hero');
  return { status: (hero?.querySelector('.lead')?.innerText ?? '').trim(), primaryHref: hero?.querySelector('a.primary')?.href ?? '',
    brandHref: document.querySelector('a.brand')?.href ?? '', cards: [...document.querySelectorAll('section h2')].map((n) => n.textContent.trim()),
    devices: [...document.querySelectorAll('#devices ~ ul li, section[aria-labelledby=devices] li')].map((n) => n.textContent.replace(/\\s+/g, ' ').trim()),
  }; })()`);

async function follow(selector: string, target: string, destination: string = target): Promise<boolean> {
  const clicked = await cdp.ev<boolean>(`(() => {
    const link = document.querySelector(${JSON.stringify(selector)});
    if (!link?.getClientRects().length || link.href !== ${JSON.stringify(target)}) return false;
    link.scrollIntoView({ block: 'center' }); link.click(); return true;
  })()`);
  if (!clicked) return false;
  return waitFor(`location.href === ${JSON.stringify(destination)} && document.readyState !== 'loading'`);
}

async function waitFor(expression: string): Promise<boolean> {
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    if (await cdp.ev<boolean>(expression)) return true;
  }
  return false;
}

const screen = () => cdp.ev<{ url: string; text: string }>(`({ url: location.href.replace(/[?#].*$/, ''), text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300) })`);
async function record(step: string, pass: boolean, detail: string): Promise<void> {
  const shot = join(out, `${String(steps.length + 1).padStart(2, '0')}-${step}-${width}.png`);
  await cdp.png(shot);
  const s = await screen();
  steps.push({ step, pass: pass === true, detail, url: s.url, shot });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${step} · ${detail} · ${s.url}`);
}

try {
  await cdp.send('Page.navigate', { url: `${SITE}/#next` });
  await sleep(4000);
  await cdp.ev(`(() => { document.getElementById('signup')?.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(600);
  const formOk = await cdp.ev<boolean>(`!!document.getElementById('signup')`);
  await record('signup-form', formOk, formOk ? 'sign-up form on the home page' : 'no #signup form');

  await cdp.ev(`(() => { const c = document.querySelector('#signup input[type=checkbox]'); if (c && !c.checked) c.click(); return true; })()`);
  await cdp.ev(`(() => { const b = [...document.querySelectorAll('#signup button')].find((n) => /Google/.test(n.textContent)); b?.click(); return !!b; })()`);
  let at = await screen();
  // After a non-KCB sign-up whose member has no handle yet (members-api.ts callback), the 303 lands on the success
  // redirect — the site page with the handle step. A member who already has a handle lands on the API home.
  for (let i = 0; i < 30 && at.url !== `${SITE}/members/`; i++) { await sleep(500); at = await screen(); }
  await record('google-round-trip', at.url === `${SITE}/members/` && intercepted.includes('api GET /v1/members/oauth/google/callback → 303'), `landed on ${at.url}`);

  // The handle step on the site page the callback landed on: the page's own JS reads the member (no handle yet) and
  // unhides its «핸들» section. Matched by the heading's own words, never the product's constant.
  await sleep(3000);
  const landing = await homeFacts();
  const hasHandleStep = landing.cards.some((t) => /핸들/.test(t))
    && await cdp.ev<boolean>("!!document.querySelector('#handle-form')?.getClientRects().length");
  await record('handle-step', hasHandleStep, hasHandleStep
    ? `handle step on the site page the callback landed on («${landing.cards.find((t) => /핸들/.test(t))}»)`
    : 'no handle step heading on the site page the callback landed on');

  // The handle claim through the site page's form (#handle-input → submit → PUT /v1/members/handle, in-process API).
  const member = world.memberStore.memberForGoogleSub('fake-google-member-1');
  if (member) relay.bind(world.memberStore, member.id);
  const handleForm = await cdp.ev<boolean>(`!!document.getElementById('handle-form')`);
  if (handleForm) {
    await cdp.ev(`(() => { const i = document.getElementById('handle-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(i, ${JSON.stringify(handle)}); i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true }));
      const b = [...document.querySelectorAll('#handle-form button')].find((n) => n.getClientRects().length); b?.click(); return !!b; })()`);
    await sleep(2500);
    const claimed = member ? world.memberStore.handleForMember(member.id) : null;
    const said = await cdp.ev<string>(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 240)`);
    await record('handle-claim', claimed === handle, `store handle = ${claimed ?? '-'} · page «${said}»`);
  } else {
    await record('handle-claim', false, 'no #handle-form on the site page the callback landed on');
  }

  // The member home the API renders, after the claim: its status line and whether its buttons lead anywhere.
  const opened = await follow('#home-open', HOME);
  await record('my-elanous-target', opened && await cdp.ev<boolean>("!!document.querySelector('.hero #welcome')"), '내 엘라누스 열기 → ' + HOME);
  const home = await homeFacts();
  const empty = await cdp.ev<boolean>(`document.querySelector('[aria-labelledby=devices] .empty')?.innerText.includes('아직 연결된 기기가 없어요')`);
  await record('home-status', opened && home.status.startsWith('연결 전') && empty && home.devices.length === 0
    && !!member && world.memberStore.listMemberKeys(member.id).length === 0, home.status);
  const guide = await follow('.hero a.primary', HOME + '#connect-guide');
  await record('primary-target', guide && await cdp.ev<boolean>(`document.querySelector('#connect-guide:target')?.innerText.includes('eln member connect')`), home.primaryHref);
  const brand = await follow('a.brand', SITE + '/');
  await record('brand-target', brand && await cdp.ev<boolean>("!!document.querySelector('#signup')"), home.brandHref);

  const issued = brand && await cdp.ev<number>(`fetch('${API}/v1/member/keys', { method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'sim-terminal' }) }).then(r => r.status)`);
  await record('device-key-api', issued === 201 && !!member && world.memberStore.listMemberKeys(member.id).some(k => k.name === 'sim-terminal'),
    'site-origin POST /v1/member/keys → ' + issued);
  await cdp.send('Page.navigate', { url: HOME });
  await waitFor("!!document.querySelector('#devices')");
  const after = await homeFacts();
  const linkedOk = /연결했어요/.test(after.status) && after.devices.length === 1 && after.devices[0]!.includes('sim-terminal');
  await record('home-linked', linkedOk, after.status + ' · ' + after.devices.join(' / '));
  const appStep = await follow('[data-member-app-step]', HOME + '#app-name');
  await record('app-name-target', appStep && await cdp.ev<boolean>("!!document.querySelector('#app-name:target') && !document.querySelector('#app-name-input').disabled"), after.primaryHref);

  // The boundary #38340 keeps: from the home's (API) origin, issuing a member key stays refused. Sent from the page with
  // its cookie; PASS only on 403. The response body is not read beyond its status.
  const keyWrite = await cdp.ev<number>(`fetch('${API}/v1/member/keys', { method: 'POST', credentials: 'include',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'sim-boundary' }) }).then((r) => r.status)`);
  await record('api-origin-key-write-refused', keyWrite === 403, `POST /v1/member/keys from the API origin → ${keyWrite} (must stay 403)`);

  // The app name («내 주소 두 가지» card): the page's own check and save buttons, through the in-process API.
  // Each control the step needs is looked up first; a missing one is named in a FAIL (never a silent pass/skip).
  const appNameControls = await cdp.ev<string[]>(`['app-name-input', 'app-name-check', 'app-name-save'].filter((id) => !document.getElementById(id))`);
  // MEMBER-APP-ADDRESS-NO-INVITE-1213 (대표 12-13): the invite-only rule is gone — a member without an event code gets the
  // open name form like everyone else. The old «초대를 받아 가입한 회원부터…» line showing up again is a FAIL.
  const inviteOnlyLine = await cdp.ev<string | null>(`(() => { const node = document.querySelector('[data-member-app-name-needs-event-code]');
    return node ? node.textContent.trim() : null; })()`);
  if (inviteOnlyLine !== null) {
    await record('app-slot', false, `invite-only line is back on the card: «${inviteOnlyLine}» (MEMBER-APP-ADDRESS-NO-INVITE-1213)`);
  } else if (appNameControls.length > 0) {
    await record('app-slot', false, `no app-name card control on the home: missing #${appNameControls.join(', #')}`);
  } else {
    const appName = `${handle}app`;
    await cdp.ev(`(() => { const i = document.getElementById('app-name-input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(i, ${JSON.stringify(appName)}); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await cdp.ev(`document.getElementById('app-name-check').click()`);
    await sleep(1500);
    await cdp.ev(`document.getElementById('app-name-save').click()`);
    await sleep(2500);
    const slot = member ? world.memberStore.appSlotForMember(member.id) : null;
    const cardSaid = await cdp.ev<string>(`(document.querySelector('section[aria-labelledby=app-name]')?.innerText ?? '').replace(/\\s+/g, ' ').slice(0, 220)`);
    await record('app-slot', slot?.appSlug === appName && cardSaid.includes(appName), `store slot = ${slot ? slot.appSlug : '-'} · card «${cardSaid}»`);
  }

  // Saving the first app name must bring the member back to the serving gate.
  await waitFor("!!document.querySelector('[data-member-webchat-entry]')");
  const entry = await cdp.ev<string>(`document.querySelector('[data-member-webchat-entry]')?.href ?? ''`);
  const handoff = API + '/v1/members/webchat-handoff';
  await record('webchat-entry', linkedOk && entry === handoff, entry || 'missing webchat entry');
  const landed = await follow('[data-member-webchat-entry]', handoff, CHAT + '/app/chat/');
  await record('webchat-target', landed && exchange && intercepted.includes('chat GET /app/chat/ → 200') && await cdp.ev<boolean>(`!!document.querySelector('meta[name=elanous-bare-webchat][content="1"]')`),
    'handoff exchange=' + exchange);
  const composer = landed && exchange && await waitFor(`[...document.querySelectorAll('textarea')].some(n => n.getClientRects().length && !n.disabled)
    && !!document.querySelector('button[aria-label=Send]')?.getClientRects().length`);
  await record('start-lands', composer, 'visible chat composer=' + composer);
  if (composer) {
    await cdp.ev(`(() => {
      const input = [...document.querySelectorAll('textarea')].find(n => n.getClientRects().length && !n.disabled);
      input.focus();
      return true;
    })()`);
    await cdp.send('Input.insertText', { text: prompt });
    if (await waitFor(`!!document.querySelector('button[aria-label=Send]:enabled')`)) {
      await cdp.ev(`document.querySelector('button[aria-label=Send]:enabled').click()`);
      await waitFor(`!!document.querySelector('[data-elanous-message=assistant][data-elanous-streaming=false]')`);
    }
  }
  const visibleReply = composer && !!streamReply && await cdp.ev<boolean>(`
    [...document.querySelectorAll('[data-elanous-message=user]')].some(n => n.innerText.includes(${JSON.stringify(prompt)}))
    && [...document.querySelectorAll('[data-elanous-message=assistant][data-elanous-streaming=false][data-elanous-incomplete=false]')]
    .some(n => n.getClientRects().length && n.innerText.includes(${JSON.stringify(streamReply)}))`);
  await record('first-message', promptStatus === 200 && visibleReply,
    `POST /v1/prompt/stream → ${promptStatus || 'missing'} · test model turn-end=${!!streamReply} · rendered reply=${visibleReply}`);
  await cdp.send('Page.navigate', { url: HOME });
  await waitFor("!!document.querySelector('#devices')");

  const otherSignup = await world.membersApi.handle(new Request(`${callbackUrl.origin}/v1/members`, {
    method: 'POST',
    headers: { origin: SITE, 'content-type': 'application/json' },
    body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' } }),
  }));
  const otherAuthBody = otherSignup?.status === 201 ? await otherSignup.json() as { authorizationUrl: string } : null;
  const otherStateCookie = otherSignup?.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
  let crossAccountOk = false;
  let crossAccountDetail = 'failed to provision second account';
  if (otherAuthBody && otherStateCookie) {
    const otherAuth = world.googleWorld.authorize(otherAuthBody.authorizationUrl);
    const otherCb = await world.membersApi.handle(new Request(`${callbackUrl.origin}${callbackUrl.pathname}?code=${otherAuth.code}&state=${otherAuth.state}`, {
      headers: { cookie: otherStateCookie },
    }));
    const otherCookie = otherCb?.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
    const otherHome = await world.membersApi.handle(new Request(`${callbackUrl.origin}/v1/members/home`, {
      headers: { cookie: otherCookie },
    }));
    const otherHomeText = otherHome ? await otherHome.text() : '';
    const leaksHandle = otherHomeText.includes(handle);
    const leaksDevice = otherHomeText.includes('sim-terminal');
    crossAccountOk = otherHome?.status === 200 && !leaksHandle && !leaksDevice;
    crossAccountDetail = `other account home status=${otherHome?.status ?? 0} leaksHandle=${leaksHandle} leaksDevice=${leaksDevice}`;
  }
  await record('session-cross-account', crossAccountOk, crossAccountDetail);

  // SIGNUP-SESSION-PERSIST boundary 2: logout clears cookie & revokes server session -> re-entering /v1/members returns 401.
  const logoutStatus = await cdp.ev<number>(`fetch('${API}/v1/members/logout', { method: 'POST', credentials: 'include' }).then((r) => r.status)`);
  const afterLogoutMe = await cdp.ev<number>(`fetch('${API}/v1/members', { credentials: 'include' }).then((r) => r.status)`);
  await record('session-logout-reenter', logoutStatus === 200 && afterLogoutMe === 401,
    `POST /v1/members/logout → ${logoutStatus} · subsequent GET /v1/members → ${afterLogoutMe} (must be 401)`);

  // SIGNUP-SESSION-PERSIST boundary 3: expired session is rejected fail-closed (null / 401).
  let expiredOk = false;
  let expiredDetail = 'member missing';
  if (member) {
    const fresh = world.memberStore.createSession(member.id);
    const activeBefore = world.memberStore.memberForSession(fresh.token) !== null;
    const pastExpiry = new Date(Date.parse(fresh.expiresAt) + 1_000).toISOString();
    const activeAfter = world.memberStore.memberForSession(fresh.token, pastExpiry) !== null;
    expiredOk = activeBefore && !activeAfter;
    expiredDetail = `beforeExpiry=${activeBefore} afterExpiry=${activeAfter}`;
  }
  await record('session-expired', expiredOk, expiredDetail);
} catch (error) {
  steps.push({ step: 'aborted', pass: false, detail: String(error), url: '', shot: '' });
} finally {
  events.close();
  cdp.close();
  world.close();
}

for (const step of missingSignupSteps(steps)) {
  steps.push({ step, pass: false, detail: 'not observed', url: '', shot: '' });
}
const receipt = { at: new Date().toISOString(), width, port, green: steps.every((s) => s.pass === true) && !intercepted.some(line => line.startsWith('error ')), steps, intercepted };
writeFileSync(join(out, `receipt-${width}.json`), `${JSON.stringify(receipt, null, 2)}\n`);
console.log(`${receipt.green ? 'GREEN' : 'RED'} · ${steps.filter((s) => s.pass).length}/${steps.length} · ${join(out, `receipt-${width}.json`)}`);
console.log(intercepted.join('\n'));
process.exit(receipt.green ? 0 : 1);
