// Recognise a request without starting a new job. Resolving a name and moving a
// result are separate: a name is not evidence that a screen may read anything.
export type ScreenWish = { readonly target?: string };

export function screenWish(text: string): ScreenWish | undefined {
  const korean = /^(?:이거|이것|그거|그것)\s+(?:(.*?)\s*)?화면에\s*(?:보여\s*줘|띄워\s*줘)[.!?]?$/u.exec(text.trim());
  if (korean) {
    const target = (korean[1] ?? '').trim();
    if (!target) return {};
    return /^(?:큰|가장 큰)$/u.test(target) ? {} : { target };
  }
  const english = /^show it on the (.+?)[.!?]?$/iu.exec(text.trim());
  if (english) {
    const target = english[1]!.trim();
    return /^(?:big|biggest|largest) screen$/iu.test(target) ? {} : { target };
  }
  return undefined;
}

import type { Device } from './device-list.js';
import type { MakeDoorRule } from './door-rules.js';
import { whatItSees, type RawWork } from './what-it-sees.js';
import type { WorkItem } from './wire.js';

const FRONT_MS = 60_000; // not-policy: one minute in front
export function bringToScreen(now: () => number) {
  const front = new Map<string, { id: string; until: number }>();
  return {
    async say(text: string, source: Device, connected: readonly Device[], work: readonly RawWork[]): Promise<{ text?: string; id?: string } | undefined> {
      const wish = screenWish(text); if (!wish) return undefined;
      const own = new Set((source.says ?? []).map(([, id]) => id));
      const last = work.filter((w) => own.has(w.id) && w.status === 'done').sort((a, b) => b.start - a.start)[0];
      if (!last) return { text: '이 기기에서 끝난 결과가 아직 없어요.' };
      // Only structured, explicitly wall-capable results, not ordinary job summaries.
      if (!(last.picture || last.pair || last.toast)) return { text: '이 결과는 함께 보는 화면에 보낼 수 없어요.' };
      const eligible = connected.filter((d) => d.shared && ['lg', 'samsung', 'appletv'].includes(d.kind) && !d.outside);
      const targets = wish.target ? eligible.filter((d) => d.name.toLocaleLowerCase() === wish.target!.toLocaleLowerCase()) : eligible.slice(0, 1);
      if (!targets.length) return { text: '연결된 화면을 찾지 못했어요.' };
      if (targets.some((d) => !d.may.includes('see') || !d.answers || !whatItSees([last], [], d)[0]?.result)) return { text: '그 화면은 이 결과를 볼 수 없어요.' };
      for (const d of targets) front.set(d.id, { id: last.id, until: now() + FRONT_MS });
      return { id: last.id };
    },
    connected(devices: readonly Device[]): void {
      const here = new Set(devices.map((device) => device.id));
      for (const id of front.keys()) if (!here.has(id)) front.delete(id);
    },
    list(device: Device, work: readonly RawWork[], list: readonly WorkItem[]): readonly WorkItem[] {
      const entry = front.get(device.id); if (!entry) return list;
      const raw = work.find((w) => w.id === entry.id);
      if (entry.until <= now() || !raw || raw.status !== 'done' || !(raw.picture || raw.pair || raw.toast) || !device.shared || !device.answers || !device.may.includes('see')) { front.delete(device.id); return list; }
      const item = whatItSees([raw], [], device)[0];
      if (!item?.result) { front.delete(device.id); return list; }
      return [{ ...item, front: true }, ...list.filter((w) => w.i !== item.i)];
    },
  };
}

/** The rule of the door for it: the sentence moves a result, and the screen that was named shows it in front. */
export const bring: MakeDoorRule = (house) => {
  const moved = bringToScreen(house.now); let work: readonly RawWork[] = [];
  return {
    async says(text, device) {
      if (!screenWish(text)) return undefined;
      const done = await moved.say(text, device, house.here(), await house.sources.work());
      return done?.text ? { why: 'screen', text: done.text } : done && { ok: true, ...(done.id ? { i: done.id } : {}) };
    },
    looked: (seen) => { work = seen.work; moved.connected(house.here()); },
    sees: (list, device) => moved.list(device, work, list),
  };
};
