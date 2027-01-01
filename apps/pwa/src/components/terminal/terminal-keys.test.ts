import { afterEach, beforeEach, expect, test } from 'bun:test';
import { takeKeysWhenSeen } from './terminal-keys';

const world = globalThis as unknown as Record<string, unknown>;
const names = ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
const before = Object.fromEntries(names.map((name) => [name, world[name]]));
let visibility: string;
let frames: Map<number, () => void>;
const frame = () => { const due = [...frames.values()]; frames.clear(); for (const run of due) run(); };
beforeEach(() => {
  visibility = 'hidden';
  frames = new Map();
  let next = 0;
  Object.assign(world, { getComputedStyle: () => ({ visibility }), requestAnimationFrame: (run: () => void) => { frames.set(++next, run); return next; }, cancelAnimationFrame: (id: number) => { frames.delete(id); } });
});
afterEach(() => { Object.assign(world, before); });
const place = {} as Element;

test('a terminal that is still hidden takes the keys at the moment it is seen, once', () => {
  let taken = 0;
  takeKeysWhenSeen(place, () => { taken += 1; });
  frame(); frame();
  expect(taken).toBe(0);
  visibility = 'visible';
  frame(); frame();
  expect(taken).toBe(1);
});

test('a terminal that is seen takes them at once; one that goes away, or stays behind another cell, never does', () => {
  let taken = 0;
  visibility = 'visible';
  takeKeysWhenSeen(place, () => { taken += 1; });
  expect(taken).toBe(1);
  visibility = 'hidden';
  takeKeysWhenSeen(place, () => { taken += 1; })();
  takeKeysWhenSeen(place, () => { taken += 1; });
  for (let i = 0; i < 200; i += 1) frame();
  expect(frames.size).toBe(0);
  visibility = 'visible';
  frame();
  expect(taken).toBe(1);
});
