// The road from outside the home, for glasses: through the relay line this Elanous already has. A yes of its own beside the home network, off until the
// person gives it. The relay carries sealed bytes and admits only the tickets named here; digits or a device's own key still decide at the door.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RelayDeviceEnd, RelayDeviceLine, RelayHostConnection } from '../relay/host-connector.js';
import { deviceTicketHash } from '../relay/device-tickets.js';
import { enrollmentPolicy } from '../relay/enrollment-policy.js';
import type { DeviceDoor } from './door.js';
import type { OutsideState } from './house-devices-contract.js';

const NAME_AGAIN_MS = 6 * 60 * 60_000; // not-policy: a quarter of the time the relay keeps a ticket

export type RelaySide = Pick<RelayHostConnection, 'serverId' | 'takesDeviceTickets' | 'nameDeviceTickets'>;

export function createOutsideRoad(o: { readonly dir: string; readonly offered: () => boolean; readonly door: () => Promise<DeviceDoor>; readonly now?: () => number }) {
  const file = join(o.dir, 'device-outside.json'), now = o.now ?? Date.now;
  let relay: RelaySide | undefined, road: ReturnType<DeviceDoor['outside']> | undefined, door: DeviceDoor | undefined, named = 0;
  const wanted = (): boolean => { try { const st = lstatSync(file); return st.isFile() && (JSON.parse(readFileSync(file, 'utf8')) as { on?: unknown }).on === true; } catch { return false; } }; // no file, or one that says nothing: off
  const keep = (on: boolean): void => { mkdirSync(o.dir, { recursive: true, mode: 0o700 }); const half = `${file}.${process.pid}.tmp`; writeFileSync(half, JSON.stringify({ on }), { mode: 0o600 }); renameSync(half, file); };
  const state = (): OutsideState => !o.offered() ? 'not-offered' : !wanted() ? relay?.takesDeviceTickets ? 'off' : 'not-here' : road && relay?.takesDeviceTickets ? 'on' : 'waiting';
  /** Follows the person's yes and the relay line. */
  async function follow(): Promise<OutsideState> {
    if (!o.offered() || !wanted()) { if (road) door?.closeOutside(); road = undefined; return state(); }
    if (!relay?.takesDeviceTickets) return state();
    door = await o.door(); named = now();
    if (road) road.nameAgain();
    else road = door.outside((tickets) => { relay?.nameDeviceTickets(tickets.map(({ ticket, until, once }) => ({ hash: deviceTicketHash(ticket), until, ...(once ? { once } : {}) }))); });
    return state();
  }
  return {
    wanted, state, follow,
    choose(on: boolean): Promise<OutsideState> { if (o.offered()) keep(on); return follow(); },
    /** The line to the relay is there, or gone. */
    relay(side: RelaySide | undefined): void { relay = side; },
    /** A line the relay admitted by one of our tickets. */
    line(far: RelayDeviceLine): RelayDeviceEnd { if (road) return road.line(far); far.close(); return { take() {}, gone() {} }; },
    due: (): boolean => road !== undefined && now() - named > NAME_AGAIN_MS,
    /** For one pair of glasses: worth one line, for as long as its digits live. The link is shown to the person and written nowhere. */
    invite(): { readonly link: string; readonly code: string; readonly until: number } | null {
      if (state() !== 'on') return null;
      const { ticket, until } = road!.invite(), link = `${enrollmentPolicy.glassesPageUrl}#t=${ticket}&c=${relay!.serverId}`;
      return { link, code: `fb-viewapp://web_app_deep_link?appName=${encodeURIComponent('엘라누스')}&appUrl=${encodeURIComponent(link)}`, until }; // `code`: what the glasses themselves read when they look at it; a phone would open the link in the phone
    },
  };
}
