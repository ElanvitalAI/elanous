// ONE-DOOR-FOR-NOTICES — /v1/notices: the list of the bell, and what an open page says and is told. The owner's only, by the
// owner's own key: the list can answer an approval, so a page of this address without the key (a member, a link to one app) and an open door
// are not enough. A member's rooms keep their own push (src/rooms/room-push.ts).
import { authFailureResponse, bearerCredential, checkAuth, type MetaAuthOpts } from '../nexus/api/meta-auth.js';
import { answeringDevice } from '../nexus/api/request-device.js';
import { listSubscriptions } from '../web-push/subscriptions.js';
import { iphoneMark } from './iphone.js';
import { awaySinceComputerView } from './away.js';
import { noticeDoor, zoneName } from './notice-door.js';
import { heardZone } from './whose-zone.js';
import { isQuietHours } from './notice-policy.js';

const text = (value: unknown, max = 200): value is string => typeof value === 'string' && value.length > 0 && value.length <= max; // not-policy: a bound on input
const PLACES_MAX = 20; // not-policy: a bound on input

export async function handleNotices(req: Request, opts: MetaAuthOpts): Promise<Response> {
  if (!checkAuth(req, opts)) return authFailureResponse(req, opts);
  const key = bearerCredential(req, opts);
  if (key !== 'bearer-match' && key !== 'temp-token') return Response.json({ error: 'unauthorized' }, { status: 401 });
  const door = noticeDoor(), what = new URL(req.url).pathname.slice('/v1/notices'.length);
  const list = () => Response.json({ waiting: door.waiting(), items: door.list(), settings: door.settings(),
    phones: listSubscriptions().filter(record => iphoneMark(record.subscription.endpoint)).map(({ id, label, createdAt }) => ({ id, label: label ?? 'iPhone', at: createdAt })) });
  if (req.method === 'GET' && !what) return list();
  if (req.method === 'GET' && what === '/answers') return Response.json({ answers: door.keptAnswers() });
  if (req.method === 'GET' && what === '/away') return Response.json(awaySinceComputerView(door.ledger, door.awayNow()));
  if (req.method !== 'POST') return Response.json({ error: 'not-found' }, { status: 404 });
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  const refused = () => Response.json({ error: 'invalid-body' }, { status: 400 });
  if (!body || typeof body !== 'object') return refused();
  switch (what) {
    case '/away': {
      const { through } = body;
      if (typeof through !== 'number' || !Number.isSafeInteger(through) || through < 0 || through > door.awayNow()) return refused();
      door.ledger.markAwayView(through);
      return Response.json({ ok: true });
    }
    case '/here': {
      const { page, device, kind, front, idleMs, places, can, zone } = body;
      if (!text(page) || !text(device) || (kind !== 'computer' && kind !== 'phone') || typeof front !== 'boolean' || typeof idleMs !== 'number' || !(idleMs >= 0)
        || !Array.isArray(places) || places.length > PLACES_MAX || !places.every(place => text(place)) || typeof can !== 'boolean') return refused();
      if (kind === 'phone') await heardZone(req, zone);
      return Response.json(door.beat({ page, device, kind, front, idleMs, places, can, ...(text(zone, 60) ? { zone } : {}) }));
    }
    // An app that is no page says only this, when it is opened. The name of a zone, never a place. A page inside the app shows the lines.
    // `hand`: the owner sets it here, with the owner's own key and not with one of a phone.
    case '/zone': {
      if (!zoneName(body.zone) || (body.hand !== undefined && (body.hand !== true || key !== 'bearer-match'))) return refused();
      await heardZone(req, body.zone, body.hand === true);
      return Response.json({ ok: true, lines: door.lines() });
    }
    case '/looking': {
      const { page, places } = body;
      if (!text(page) || !Array.isArray(places) || places.length > PLACES_MAX || !places.every(place => text(place))) return refused();
      door.looks(page, places);
      return Response.json({ ok: true });
    }
    case '/later':
      if (!text(body.key) || typeof body.until !== 'number' || !Number.isSafeInteger(body.until)) return refused();
      return door.later(body.key, body.until) ? list() : Response.json({ error: 'cannot-snooze' }, { status: 409 });
    case '/answer':
      if (!text(body.key) || typeof body.yes !== 'boolean') return refused();
      return door.answer(body.key, body.yes, answeringDevice(req)) ? list() : Response.json({ error: 'over' }, { status: 409 });
    case '/open':
      if (!text(body.key)) return refused();
      door.opened(body.key);
      return list();
    case '/put-away':
      door.putAway();
      return Response.json({ ok: true, lines: door.lines() });
    case '/clear':
      door.clear();
      return list();
    case '/settings': {
      const { computer, phone, quiet } = body;
      if (typeof computer !== 'boolean' || typeof phone !== 'boolean' || !isQuietHours(quiet)) return refused();
      door.ledger.saveSettings({ computer, phone, quiet: { on: quiet.on, from: quiet.from, to: quiet.to } });
      return list();
    }
    default: return Response.json({ error: 'not-found' }, { status: 404 });
  }
}
