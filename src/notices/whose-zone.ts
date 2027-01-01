// NIGHT-IS-WHERE-THE-PHONE-IS — whose word counts for the time zone of the person's phone. The quiet hours follow it, so a page in the size of a phone that
// somebody opens with the owner's key on another computer must not move them (12-30: a check in Seoul did, while the phone was in Sydney).
import { matchPhoneKey } from '../auth/phone-keys.js';
import { debug } from '../debug/log.js';
import { requestDevice } from '../nexus/api/request-device.js';
import { listSubscriptions } from '../web-push/subscriptions.js';
import { callsOwnPhones } from './apple-here.js';
import { iphoneMark, phoneBehind } from './iphone.js';
import { noticeDoor, phoneSaysZone, zoneName } from './notice-door.js';

type Teller = 'phone' | 'browser' | 'hand';
/** Null: this one gets no notices here, so where it is says nothing about the phone that does. */
async function tellerOf(req: Request): Promise<Teller | null> {
  const device = requestDevice(req), phone = matchPhoneKey(req.headers.get('authorization')?.replace(/^Bearer /u, '').trim(), { device });
  const marks = listSubscriptions().map((one) => iphoneMark(one.subscription.endpoint)).filter((mark) => mark !== null);
  if (callsOwnPhones()) { // a headquarters knows each phone it calls by the device its gate saw
    if (phone && device) for (const mark of marks) if (await phoneBehind(mark) === device) return 'phone';
    return null;
  }
  // Elsewhere: once the app on a phone takes the notices, only a phone with a key of its own. Before that a phone's browser takes them.
  return phone ? 'phone' : marks.length ? null : 'browser';
}

let turnedAway = ''; // one line for each new word that does not count, not one for each beat of a page
/** Writes the zone down when it changed and the word counts. `hand`: the owner sets it at the headquarters, with the owner's own key. */
export async function heardZone(req: Request, value: unknown, hand = false): Promise<void> {
  const zone = zoneName(value), was = noticeDoor().settings().phoneZone;
  if (!zone || zone === was) return;
  const by = hand ? 'hand' : await tellerOf(req);
  if (by) phoneSaysZone(zone);
  else if (turnedAway === zone) return;
  turnedAway = by ? '' : zone;
  debug.log('notices', by ? 'zone' : 'zone-not-the-phone', { zone, was: was ?? null, by, listed: !!requestDevice(req), page: /^Mozilla\//.test(req.headers.get('user-agent') ?? '') });
}
