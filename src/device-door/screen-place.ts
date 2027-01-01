// A place narrows what this device may already see; it never grants a right.
import type { Device } from './device-list.js';
import type { WorkItem } from './wire.js';
import { parseDrinkOrder } from '../exec-requests/guest-drink.js';

export const SCREEN_PLACES = ['everything', 'drawings', 'words', 'questions', 'drinks'] as const;
export type ScreenPlace = typeof SCREEN_PLACES[number];
export function isScreenPlace(value: unknown): value is ScreenPlace {
  return typeof value === 'string' && (SCREEN_PLACES as readonly string[]).includes(value);
}
const invitations: Record<Exclude<ScreenPlace, 'everything'>, string> = {
  drawings: '무엇이든 그려 달라고 말해 보세요', words: '무엇이든 써 달라고 말해 보세요', questions: '질문을 해 보세요', drinks: '마실 것을 부탁해 보세요',
};
export function screenPlace(items: readonly WorkItem[], device: Pick<Device, 'place' | 'may'>): WorkItem[] {
  const place = device.place ?? 'everything';
  if (!device.may.includes('see')) return [];
  if (place === 'everything' || !isScreenPlace(place)) return [...items];
  const matches = items.filter((item) => place === 'drawings' ? item.result?.kind === 'poster' : place === 'words' ? item.result?.kind === 'line' || item.result?.kind === 'list' : place === 'questions' ? item.s === 'ask' : !!parseDrinkOrder(item.say ?? ''));
  return matches.length ? matches : [{ i: `place-${place}`, name: invitations[place], s: 'wait' }];
}
