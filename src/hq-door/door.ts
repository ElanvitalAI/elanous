// HQ-DOOR — the outside door of a headquarters: one address where its owner opens and draws in Elanous Design, and nothing else (CEO 2027-01-01).
// S: the headquarters is reached inside its private network only. C: over the relay anybody can knock, and the headquarters' service behind an ordinary
// address holds chat, terminals, files and keys. Q: how does the owner get in from anywhere without opening those? A: a program of its own with a list of
// what passes; the company sign-in (a one-time ticket) AND a passkey opened by a finger; every other request is the same plain 404.
// 세 얼굴: 관측 = `hq-door` lines (no secret, no name) / 판단 근거 = `kept.ts` (one owner-only file) / 인계 = `eln hq-door off`, a device ended alone.
import { createHash, randomBytes } from 'node:crypto';
import limits from '../../graphs/policies/hq-door.yaml';
import { LET_IN_CODE, letIn, whoAsks } from '../auth/let-in.js';
import { debug } from '../debug/log.js';
import { BOARDS, boardsOf, DOCS, documentsOf, type DesignLinkDoor } from '../nexus/api/design-link.js';
import { handleBareStaticAsset, handleStaticAppRequest } from '../nexus/api/static-app.js';
import { sendStatic } from '../nexus/api/static-keep.js';
import { isBareStaticAssetRequest } from '../relay/bare-static-path.js';
import { goodJoinCode, joinDevice, readKept, type DoorKept } from './kept.js';
import { DOOR_PAGE, DOOR_SCRIPT } from './page.js';
import { createOutside } from './forward.js';
import { DOOR_SIGN, outsideLimits, outsidePage, outsideRule, outsideSigns } from './outside.js';
import { newPasskey, signedBy } from './passkey.js';
import { readSessions, writeSessions } from './sessions.js';

export interface HqDoorPorts {
  /** Is this one-time ticket of the company's own headquarters? Asked of the member server. */
  readonly operator: (ticket: string) => Promise<'yes' | 'no' | 'busy' | 'unreachable'>;
  /** Where the company sign-in stands: the only other site whose form may bring a ticket, and where the page sends a person. */
  readonly signIn: { readonly origin: string; readonly page: string };
  /** The headquarters' own address inside its private network, where it asks Tailscale which device calls. Told to nobody before the company sign-in. */
  readonly near?: string;
  readonly boards: DesignLinkDoor['boards'];
  readonly docs: NonNullable<DesignLinkDoor['docs']>;
  /** The headquarters' own service, asked with the door's key (HQ-OUTSIDE). Absent: only Design stands here. */
  readonly service?: (req: Request) => Promise<Response>;
  /** The built pages of the app. */
  readonly pages: string;
  readonly dir: string;
  readonly now?: () => number;
}

export const HQ_DOOR_COOKIE = '__Host-hq_door';
/** The one page of the app that stands here (apps/pwa/src/app/design/link). */
const DESIGN = '/app/design/link/';
const CHAT = '/app/chat/';
interface Session { readonly signedAt: number; usedAt: number; /** Whose finger opened it; null: signed in, no finger yet. */ device: string | null; question: { readonly text: string; readonly until: number; /** What the finger says yes to: coming in, a new passkey, one new device of the private network (its code), or one request (`yes:` and its sum). */ readonly about: string } | null; /** The finger's yes for one request. */ yes?: { readonly token: string; readonly what: string; readonly until: number } }

const nothing = (): Response => new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } });
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const hash = (secret: string): string => createHash('sha256').update(secret).digest('hex');
/** On every answer: no frame around it, no address told to other sites, nothing kept that is not said so. */
function closed(answer: Response, page: string): Response {
  const headers = new Headers(answer.headers);
  headers.set('content-security-policy', headers.get('content-security-policy') ?? page);
  headers.set('x-frame-options', 'DENY');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'no-referrer');
  headers.set('cross-origin-opener-policy', 'same-origin');
  headers.set('cross-origin-resource-policy', 'same-origin');
  headers.set('strict-transport-security', 'max-age=31536000');
  headers.set('x-robots-tag', 'noindex');
  return new Response(answer.body, { status: answer.status, headers });
}
const OWN_PAGE = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// No frame stands on the page: a written-in HTML part of a board has nowhere to run at this address.
const APP_PAGE = "default-src 'self' blob: data:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/** What the drawing and the PDF viewer load by themselves. Public files of every installed Elanous. */
const DRAWING_FILES = /^\/app\/(?:excalidraw-assets|pdfjs)\/[A-Za-z0-9._/-]+$/u;

export function createHqDoor(ports: HqDoorPorts): (req: Request) => Promise<Response> {
  const clock = ports.now ?? Date.now, sessions = new Map<string, Session>();
  for (const { at, ...row } of readSessions(ports.dir, clock())) sessions.set(at, { ...row, question: null });
  let noted = 0;
  /** Only what a finger opened is written down. */
  const note = (now: number): void => { noted = now; writeSessions(ports.dir, [...sessions].flatMap(([at, { signedAt, usedAt, device }]) => (device === null ? [] : [{ at, signedAt, usedAt, device }]))); };
  const used = (session: Session, now: number): void => { session.usedAt = now; if (now - noted >= limits.note_ms) note(now); };
  const end = (at: string, now: number): void => { const opened = sessions.get(at)?.device != null; sessions.delete(at); if (opened) note(now); };
  let minute = 0, all = 0;
  const tried = new Map<string, number>();
  /** Counted per visitor (the relay's number for an address), and all together so that a crowd does not reach the member server through us. */
  const tooMany = (req: Request, now: number): boolean => {
    const at = Math.floor(now / 60_000), who = req.headers.get('x-elanous-visitor-hash')?.slice(0, 64) ?? '';
    if (at !== minute) { minute = at; all = 0; tried.clear(); }
    const mine = (tried.get(who) ?? 0) + 1;
    if (tried.size < limits.waiting_most || tried.has(who)) tried.set(who, mine);
    return mine > limits.tries_a_minute || ++all > limits.waiting_most;
  };
  /** How long a sign-in waits for the finger: while a link for a new device stands open, as long as that link; otherwise two minutes. It opens nothing meanwhile. */
  const waits = (kept: DoorKept, now: number): number => (kept.join && Date.parse(kept.join.until) > now ? limits.join_ms : limits.finger_ms);
  const alive = (s: Session, kept: DoorKept, now: number): boolean => s.signedAt > Date.parse(kept.endedAt) && now - s.signedAt < limits.session_ms
    && (s.device === null ? now - s.usedAt < waits(kept, now) : kept.devices.some((d) => d.short === s.device));
  const isOpen = (s: Session | undefined, now: number): boolean => !!s && s.device !== null && now - s.usedAt < limits.idle_ms;
  const secretOf = (req: Request): string => new RegExp(`(?:^|;\\s*)${HQ_DOOR_COOKIE}=([A-Za-z0-9_-]{43})(?:;|$)`, 'u').exec(req.headers.get('cookie') ?? '')?.[1] ?? '';
  const find = (req: Request, kept: DoorKept, now: number): { at: string; session: Session } | undefined => {
    const secret = secretOf(req), at = secret && hash(secret), session = at ? sessions.get(at) : undefined;
    if (!session) return undefined;
    if (!alive(session, kept, now)) { end(at, now); return undefined; }
    return { at, session };
  };
  const begin = (session: Session, kept: DoorKept, now: number): string => {
    for (const [at, one] of sessions) if (!alive(one, kept, now)) sessions.delete(at);
    const kind = [...sessions].filter(([, one]) => (one.device === null) === (session.device === null));
    const most = session.device === null ? limits.waiting_most : limits.sessions_most;
    for (const [at] of kind.slice(0, Math.max(0, kind.length - most + 1))) sessions.delete(at); // the oldest go
    const secret = randomBytes(32).toString('base64url');
    sessions.set(hash(secret), session);
    if (session.device !== null) note(now);
    return `${HQ_DOOR_COOKIE}=${secret}; Path=/; Max-Age=${Math.floor(limits.session_ms / 1000)}; HttpOnly; Secure; SameSite=Strict`;
  };
  /** The page of this very address asks: the browser itself says so in headers no page can write. Without them it is a no. */
  const ownPage = (req: Request, host: string): boolean => {
    const origin = req.headers.get('origin');
    if (req.headers.get('sec-fetch-site') !== 'same-origin') return false;
    // The relay writes its inner form (http) of this address when the outer one was exactly right.
    return origin === null ? req.method === 'GET' : origin === `https://${host}` || origin === `http://${host}`;
  };
  const sent = async (req: Request): Promise<Record<string, unknown> | null> => {
    if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
    const text = await req.text();
    if (text.length > limits.body_characters) return null;
    try { const body = JSON.parse(text) as unknown; return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; } catch { return null; }
  };
  const refuse = (reason: string, status: number): Response => { debug.log('hq-door', 'refused', { reason }); return json({ ok: false, reason }, status); };

  /** The form of the sign-in page brings the ticket in its body, so no address and no log of addresses ever holds it. */
  async function ticket(req: Request, now: number, kept: DoorKept): Promise<Response> {
    const back = (reason?: string): Headers => { if (reason) debug.log('hq-door', 'refused', { reason }); return new Headers({ location: reason ? `/?no=${reason}` : '/', 'cache-control': 'no-store' }); };
    if (req.headers.get('origin') !== ports.signIn.origin) return nothing();
    if (tooMany(req, now)) return new Response(null, { status: 303, headers: back('busy') });
    const text = await req.text(), given = text.length <= limits.body_characters ? new URLSearchParams(text).get('ticket') : null;
    if (!given || !/^hqt_[A-Za-z0-9_-]{43}$/u.test(given)) return new Response(null, { status: 303, headers: back('account') });
    const operator = await ports.operator(given);
    if (operator !== 'yes') return new Response(null, { status: 303, headers: back(operator === 'no' ? 'account' : operator === 'busy' ? 'busy' : 'server') });
    const headers = back();
    headers.append('set-cookie', begin({ signedAt: now, usedAt: now, device: null, question: null }, kept, now));
    debug.log('hq-door', 'signed-in', {});
    return new Response(null, { status: 303, headers });
  }

  async function steps(req: Request, path: string, now: number, kept: DoorKept): Promise<Response> {
    if (!ownPage(req, kept.host)) return nothing();
    const found = find(req, kept, now), session = found?.session;
    // A sign-in without a finger ends soon: the page counts with it.
    const left = session && session.device === null ? Math.max(0, waits(kept, now) - (now - session.usedAt)) : undefined;
    if (path === '/door/state' && req.method === 'GET') return json({ ...(left === undefined ? {} : { left }), ...(session && ports.near ? { near: ports.near } : {}), step: isOpen(session, now) ? 'open' : session ? (kept.devices.length ? 'finger' : 'no-device') : 'sign-in', signIn: ports.signIn.page });
    if (path === '/door/open' && req.method === 'GET') return isOpen(session, now) ? json({ parts: ['design', ...kept.parts] }) : refuse(session ? 'finger' : 'sign-in', 401);
    if (req.method !== 'POST') return nothing();
    if (path === '/door/leave') { if (found) end(found.at, now); return json({ ok: true }); }
    if (path !== '/door/ask' && path !== '/door/finger' && path !== '/door/join' && path !== '/door/failed' && path !== '/door/yes' && path !== '/door/new-device' && path !== '/door/let-in' && path !== '/door/here' && path !== '/door/lock') return nothing();
    if (!found || !session) return refuse('sign-in', 401);
    // The page has locked itself: so does the door, for this one session, and it is written down so that a restart does not open it. It never opens anything.
    if (path === '/door/lock') { if (isOpen(session, now)) { session.usedAt = now - limits.idle_ms; note(now); } return json({ ok: true }); }
    if (tooMany(req, now)) return refuse('busy', 429);
    // The page tells that a person pressed or typed. What it asks by itself does not count (see `headquarters`).
    if (path === '/door/here') { if (!isOpen(session, now)) return refuse('finger', 401); used(session, now); return json({ ok: true, idle: limits.idle_ms }); }
    const body = await sent(req);
    if (!body) return refuse('malformed', 400);
    if (path === '/door/failed') { // the phone itself said no: only the name of its error is kept
      const name = typeof body.name === 'string' && /^[A-Za-z]{1,40}$/u.test(body.name) ? body.name : 'unnamed';
      debug.log('hq-door', 'phone-refused', { name, join: body.join === true, inside: body.inside === true, safari: body.safari === true, ms: Number.isSafeInteger(body.ms) ? body.ms : null,
        kind: typeof body.kind === 'string' && /^[a-z-]{1,24}$/u.test(body.kind) ? body.kind : null, ...Object.fromEntries(['focus', 'active', 'top', 'finger', 'offered'].map((sign) => [sign, typeof body[sign] === 'boolean' ? body[sign] : null])) });
      return json({ ok: true });
    }
    if (path === '/door/new-device') {
      const asks = whoAsks(body.code, { dir: ports.dir, now });
      return asks ? json({ ok: true, ...asks }) : refuse('device-code', 403);
    }
    if (path === '/door/ask') {
      const join = body.join !== undefined, device = body.letIn !== undefined, what = typeof body.what === 'string' && /^[a-f0-9]{64}$/u.test(body.what) ? body.what : undefined;
      if (device && (join || what || !LET_IN_CODE.test(String(body.letIn)) || !whoAsks(body.letIn, { dir: ports.dir, now }))) return refuse('device-code', 403);
      if (join && (what || !goodJoinCode(body.join, ports.dir, now))) return refuse('code', 403);
      session.question = { text: randomBytes(32).toString('base64url'), until: now + limits.finger_ms, about: device ? String(body.letIn) : join ? 'join' : what ? `yes:${what}` : 'open' };
      debug.log('hq-door', 'finger-asked', { join, ...(device ? { device } : {}), ...(what ? { request: true } : {}) });
      return json({ ok: true, question: session.question.text, host: kept.host, keys: kept.devices.map((d) => d.id) });
    }
    // One question, one answer: right or wrong, it is over.
    const asked = session.question, join = path === '/door/join', lets = path === '/door/let-in';
    session.question = null;
    // A question made for one request, one device or a new passkey answers that only; it never opens the door, and the door's question answers none of them.
    if (!asked || (path === '/door/yes' ? !asked.about.startsWith('yes:') : asked.about !== (lets ? body.code : join ? 'join' : 'open'))) return refuse('no-question', 403);
    if (asked.until <= now) return refuse('late', 403);
    const want = { host: kept.host, question: asked.text };
    if (path === '/door/yes') {
      if (!isOpen(session, now)) return refuse('finger', 401);
      const by = signedBy(body.passkey, kept.devices, want);
      if (!by.ok) return refuse(by.why, 403);
      // The same finger that opened this session, not another device of the list.
      if (kept.devices.find((d) => d.id === by.value.id)?.short !== session.device) return refuse('other-key', 403);
      session.usedAt = now;
      session.yes = { token: randomBytes(32).toString('base64url'), what: asked.about.slice(4), until: now + outsideLimits.yesMs };
      debug.log('hq-door', 'yes-given', { device: session.device });
      return json({ ok: true, yes: session.yes.token });
    }
    let device: string;
    if (join) {
      const made = newPasskey(body.passkey, want);
      if (!made.ok) return refuse(made.why, 403);
      const joined = joinDevice(body.code, made.value, body.name, ports.dir, now);
      if (!joined) return refuse('code', 403);
      device = joined.short;
    } else {
      const by = signedBy(body.passkey, kept.devices, want);
      if (!by.ok) return refuse(by.why, 403);
      device = kept.devices.find((d) => d.id === by.value.id)!.short;
      // His own new computer inside the private network: written down now, and this finger opens nothing else.
      if (lets) { const made = letIn(body.code, device, { dir: ports.dir, now }); return made ? json({ ok: true, name: made.name }) : refuse('device-code', 403); }
    }
    // A new secret after the finger: one that was seen before it opens nothing. For the same device it stays the same session, with the answer that is running.
    sessions.delete(found.at); const same = session.device === device;
    // `same`: the device that had opened this session. Only then a page may show again what was being written on it.
    const answer = json({ ok: true, to: ports.service && outsidePage(CHAT, kept.parts) ? CHAT : DESIGN, same });
    answer.headers.append('set-cookie', begin(same ? Object.assign(session, { usedAt: now, question: null, yes: undefined }) : { signedAt: session.signedAt, usedAt: now, device, question: null }, readKept(ports.dir), now));
    debug.log('hq-door', 'came-in', { device, joined: join });
    return answer;
  }

  async function design(req: Request, url: URL, now: number, kept: DoorKept): Promise<Response> {
    if (!ownPage(req, kept.host)) return nothing();
    const session = find(req, kept, now)?.session;
    if (!isOpen(session, now)) return refuse(session ? 'finger' : 'sign-in', 401);
    // The page looks for changes by itself every few seconds: that is no sign of a person.
    if (req.method !== 'GET' && url.searchParams.get('action') !== 'versions') used(session!, now);
    const link = { folder: kept.folder, docs: true, edit: true };
    return url.pathname === DOCS ? documentsOf(req, url, link, ports.docs) : boardsOf(req, url, link, ports.boards);
  }

  const outside = ports.service && createOutside(ports.service);
  /** An answer runs on behind a locked page: cutting it could end the work at the headquarters. A line of news has nobody to tell then and is cut. */
  const stands = (session: Session, live: boolean): boolean => {
    try { const now = clock(); return [...sessions.values()].includes(session) && alive(session, readKept(ports.dir), now) && (!live || isOpen(session, now)); } catch { return false; }
  };
  /** A chat, a project, the board: on the list, with an open session, and with the finger once more where the list says so. */
  async function headquarters(req: Request, url: URL, now: number, kept: DoorKept): Promise<Response> {
    const rule = ownPage(req, kept.host) ? outsideRule(req.method, url, kept.parts) : null;
    if (!rule || !outside) { if (rule === null && ownPage(req, kept.host)) debug.log('hq-door', 'not-on-the-list', { method: req.method, path: url.pathname.replace(/[^a-z/_-][^/]*/giu, '*').slice(0, 120), names: [...url.searchParams.keys()].join(',').slice(0, 80) }); return nothing(); }
    const found = find(req, kept, now), session = found?.session;
    if (!found || !isOpen(session, now)) return refuse(session ? 'finger' : 'sign-in', 401);
    // An open page asks for its list and its news by itself: that is no sign of a person. A page in front of an empty chair must lock.
    if (!rule.live && req.method !== 'GET') used(session!, now);
    return outside(req, url, rule, () => stands(session!, rule.live), (what) => {
      const yes = session!.yes, given = req.headers.get('x-door-yes');
      if (!yes || given !== yes.token) return false;
      delete session!.yes; // right or wrong, it is over
      return yes.what === what && yes.until > now;
    });
  }

  return async (req) => {
    let url: URL, kept: DoorKept;
    try { url = new URL(req.url); kept = readKept(ports.dir); } catch (error) { debug.log('hq-door', 'cannot-read', { error: String(error) }, { level: 'error' }); return nothing(); }
    if (!kept.open || url.hostname !== kept.host) return nothing();
    const { pathname } = url, now = clock(), look = req.method === 'GET' || req.method === 'HEAD';
    if (look && pathname === '/') return closed(new Response(DOOR_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }), OWN_PAGE);
    if (look && pathname === '/door.js') return closed(new Response(DOOR_SCRIPT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } }), OWN_PAGE);
    if (pathname === '/door/ticket' && req.method === 'POST') return closed(await ticket(req, now, kept), OWN_PAGE);
    if (pathname.startsWith('/door/')) return closed(await steps(req, pathname, now, kept), OWN_PAGE);
    // The files of the page itself, packed: a page of fifty files goes through one narrow line.
    if (isBareStaticAssetRequest(req.method, pathname) || (look && DRAWING_FILES.test(pathname))) return closed(await sendStatic(req, handleBareStaticAsset(url, { staticDir: ports.pages }, req.method)), APP_PAGE);
    if (req.method === 'GET' && (pathname === DESIGN || pathname === `${DESIGN}index.txt` || (ports.service && outsidePage(pathname, kept.parts)))) {
      if (!isOpen(find(req, kept, now)?.session, now)) return closed(new Response(null, { status: 303, headers: { location: '/', 'cache-control': 'no-store' } }), OWN_PAGE);
      const answer = handleStaticAppRequest(url, { staticDir: ports.pages });
      if (!pathname.endsWith('/') || answer.status !== 200) return closed(answer, APP_PAGE);
      const text = (await answer.text()).replace(/<head[^>]*>/iu, (head) => head + DOOR_SIGN + (pathname === DESIGN ? '' : outsideSigns(kept.parts)));
      return closed(new Response(text, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } }), APP_PAGE);
    }
    if (pathname === DOCS || pathname === BOARDS || pathname.startsWith(`${BOARDS}/`)) return closed(await design(req, url, now, kept), APP_PAGE);
    if (pathname.startsWith('/v1/') && kept.parts.length) return closed(await headquarters(req, url, now, kept), APP_PAGE);
    return nothing();
  };
}
