// A loss belongs to a connected line, not to an old last-seen timestamp.
import { redactSecretText } from '../debug/secret-redaction.js';
import { sendPushToAll } from '../web-push/sender.js';
import type { DeviceList } from './device-list.js';
import type { RawAsk } from './what-it-sees.js';
import type { WorkItem } from './wire.js';
import { conditionOf, conditionText, type DeviceCondition } from './condition.js';

const LOST_AFTER_MS = 30_000; // not-policy: the host is told after the half-minute in this cell
interface LossRecord { readonly at: number; readonly name: string; told: boolean }

export function lostScreens(notice: (text: string) => void, save?: (id: string, loss: { readonly at: number; readonly told: boolean }) => void) {
  const known = new Set<string>(), lost = new Map<string, LossRecord>();
  return {
    restore(id: string, name: string, at: number, told: boolean): void { known.add(id); lost.set(id, { at, name, told }); },
    connected(id: string): void { known.add(id); lost.delete(id); },
    gone(id: string, name: string, at: number): void { if (known.has(id) && !lost.has(id)) lost.set(id, { at, name, told: false }); },
    ended(id: string): void { known.delete(id); lost.delete(id); },
    tick(now: number, guests: boolean): boolean {
      if (!guests) return false;
      const due = [...lost.entries()].filter(([, loss]) => !loss.told && now - loss.at >= LOST_AFTER_MS);
      if (!due.length) return false;
      const all = known.size > 1 && known.size === lost.size && due.length === known.size;
      for (const [id, loss] of due) { save?.(id, { at: loss.at, told: true }); loss.told = true; } // persist before sending: a repeated tick cannot send twice
      if (all) notice('모든 화면이 끊겼습니다');
      else for (const [, loss] of due) notice(`${loss.name} has disconnected.`);
      return true;
    },
    asks(): RawAsk[] {
      return [...lost.entries()].filter(([, loss]) => loss.told).map(([id, loss]) => ({ key: `lost-screen:${id}`, title: `${loss.name} has disconnected.`, reversible: false, can: [], as: String(loss.at) }));
    },
  };
}

// In-memory tracking of authenticated device connections. A device is not lost
// merely because it was listed at startup; it must first have been connected.
interface Loss { readonly since: number; announced: boolean }
interface InitialLoss { readonly id: string; readonly awaySince?: string }

export function createLostScreens(now: () => number = Date.now, initial: readonly InitialLoss[] = []) {
  const connected = new Set<string>();
  const losses = new Map<string, Loss>();
  for (const device of initial) {
    const since = device.awaySince === undefined ? NaN : Date.parse(device.awaySince);
    if (Number.isFinite(since)) losses.set(device.id, { since, announced: false });
  }
  return {
    connected(id: string): void { connected.add(id); losses.delete(id); },
    disconnected(id: string): void {
      if (connected.delete(id)) losses.set(id, { since: now(), announced: false });
    },
    ended(id: string): void { connected.delete(id); losses.delete(id); },
    status(id: string): { connected: boolean; awaySince?: number } {
      const loss = losses.get(id);
      return { connected: connected.has(id), ...(loss ? { awaySince: loss.since } : {}) };
    },
    /** Call once per look. The returned names are notices to send exactly once. */
    notices(guests: boolean, devices: readonly { id: string; name: string }[]): string[] {
      if (!guests) return [];
      const eligible = devices.filter((d) => {
        const loss = losses.get(d.id);
        return loss && !loss.announced && now() - loss.since >= LOST_AFTER_MS;
      });
      if (!eligible.length) return [];
      for (const d of eligible) losses.get(d.id)!.announced = true;
      if (devices.length > 1 && eligible.length === devices.length) return ['모든 화면이 끊겼습니다'];
      return eligible.map((d) => `${d.name}이 끊겼습니다`);
    },
    /** Current host-only lines disappear as soon as a device reconnects. */
    lines(devices: readonly { id: string; name: string }[]): string[] {
      const lost = devices.filter((d) => losses.get(d.id)?.announced);
      if (devices.length > 1 && lost.length === devices.length) return ['모든 화면이 끊겼습니다'];
      return lost.map((d) => `${d.name}이 끊겼습니다`);
    },
  };
}

/** The door supplies only authenticated, live lines; this adapter owns the rule. */
export function lostScreensForDoor(o: { now: () => number; devices: DeviceList; guests: () => boolean; notify?: (text: string) => void }) {
  const names = () => o.devices.list().map((d) => ({ id: d.id, name: redactSecretText(d.name) }));
  const lost = createLostScreens(o.now, o.devices.list().map((d) => ({ id: d.id, ...(d.awaySince ? { awaySince: d.awaySince } : {}) })));
  const push = o.notify ?? ((text: string) => { void sendPushToAll({ title: text, url: '/app/home/' }).catch(() => {}); });
  return {
    ...lost,
    update(ids: readonly string[]): void {
      const guests = o.guests();
      const live = new Set(ids);
      for (const d of names()) {
        const was = lost.status(d.id).connected;
        if (live.has(d.id) && !was) lost.connected(d.id);
        else if (!live.has(d.id) && was) { lost.disconnected(d.id); o.devices.away(d.id); }
      }
      for (const text of lost.notices(guests, names())) push(text);
    },
    work(mayDecide: boolean): WorkItem[] {
      return mayDecide && o.guests() ? lost.lines(names()).map((name, i) => ({ i: `lost-screen-${i}`, name, s: 'run' as const })) : [];
    },
    list() {
      return o.devices.list().map((d) => {
        const status = lost.status(d.id);
        const condition = conditionOf(d.id);
        return { ...d, ...(condition ? { condition } : {}), connected: status.connected, awaySince: new Date(status.awaySince ?? Date.parse(d.lastSeen)).toISOString() };
      });
    },
  };
}

export function deviceListLine(d: { id: string; name: string; kind: string; may: string[]; titles: boolean; answers: boolean; lastSeen: string; connected?: boolean; awaySince?: string; condition?: DeviceCondition }): string {
  return `${d.id}  ${d.name} (${d.kind})  may ${d.may.join(', ')}${d.titles ? ' · titles' : ''}${d.answers ? ' · results' : ''} · ${d.connected ? 'connected' : `away since ${d.awaySince ?? d.lastSeen}`}${conditionText(d.condition)}`;
}
