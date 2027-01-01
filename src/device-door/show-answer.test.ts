import { describe, expect, test } from 'bun:test';
import type { Device } from './device-list.js';
import { createShowAnswer, PICTURE_MOST } from './show-answer.js';

const tv: Device = { id: 'tv', hash: '', name: 'Office', kind: 'appletv', createdAt: '', lastSeen: '', may: ['see'], shared: true, titles: true, answers: true };
const src = 'data:image/jpeg;base64,/9j/4AAQ', picture = { id: 'whale', src };
function made(first: readonly Device[] = [tv]) {
  const told: [string, Record<string, unknown>][] = [], house = { here: first, paused: false };
  return { told, house, showing: createShowAnswer({ here: () => house.here, tell: (d, m) => { told.push([d, m]); return house.here.some((x) => x.id === d); }, paused: () => house.paused }) };
}

describe('one picture on one screen', () => {
  test('a shared screen asks first; then it stands there until it is taken down', () => {
    const { showing, told } = made();
    expect(showing.show('tv', picture, false)).toBe('confirmation'); expect(told).toEqual([]);
    expect(showing.show('tv', picture, true)).toBe('shown'); expect(told).toEqual([['tv', { k: 'show', picture: src }]]);
    expect(showing.screens()).toEqual([{ id: 'tv', name: 'Office', shared: true, shows: 'whale' }]);
    expect(showing.takeDown('tv', 'another')).toBe(false); expect(showing.takeDown('tv', 'whale')).toBe(true);
    expect(told.at(-1)).toEqual(['tv', { k: 'show' }]); expect(showing.screens()[0]).not.toHaveProperty('shows');
  });
  test('only a screen of the house that may show answers is offered', () => {
    const none: Device[] = [{ ...tv, outside: true }, { ...tv, kind: 'ipad' }, { ...tv, may: [] }, { ...tv, answers: false }];
    for (const d of none) { const { showing } = made([d]); expect(showing.screens()).toEqual([]); expect(showing.show('tv', picture, true)).toBe('asleep'); }
  });
  test('nothing but a JPEG of a bounded size goes there', () => {
    const { showing, told } = made();
    for (const bad of ['', 'https://example.com/a.jpg', 'data:image/svg+xml;base64,AAAA', `${src}" onload="x`, `data:image/jpeg;base64,${'A'.repeat(PICTURE_MOST)}`]) expect(showing.show('tv', { id: 'x', src: bad }, true)).toBe('not-allowed');
    expect(showing.show('tv', { id: 'a b', src }, true)).toBe('not-allowed'); expect(told).toEqual([]);
  });
  test('a screen that left forgets it, one whose right was taken is cleared, and a rest clears all', () => {
    const a = made(); a.showing.show('tv', picture, true); a.house.here = []; a.showing.looked(); a.house.here = [tv]; expect(a.showing.screens()[0]).not.toHaveProperty('shows');
    const b = made(); b.showing.show('tv', picture, true); b.house.here = [{ ...tv, answers: false }]; b.showing.looked(); expect(b.told.at(-1)).toEqual(['tv', { k: 'show' }]);
    const c = made(); c.showing.show('tv', picture, true); c.house.paused = true; c.showing.looked(); expect(c.told.at(-1)).toEqual(['tv', { k: 'show' }]); expect(c.showing.show('tv', picture, true)).toBe('resting');
  });
});
