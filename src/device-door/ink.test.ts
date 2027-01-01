import { expect, test } from 'bun:test';
import { ink } from './ink.js';
import type { House } from './door-rules.js';
import type { Device } from './device-list.js';

const act = ink({} as House).acts!.ink!.do;
const device = {} as Device;
const reply = (strokes: unknown) => act({ k: 'ink', strokes }, device);

test('ink validation rejects bad coordinates and excess points with one sentence', async () => {
  for (const strokes of [[[[0, -0.01]]], [[[1.01, 0]]], [[[NaN, 0]]], [[['0', 0]]], [[]], null, [Array.from({ length: 4001 }, () => [0, 0])]]) {
    expect(await reply(strokes)).toEqual({ why: 'ink', text: 'Keep all strokes inside the sheet and use at most 4,000 points.' });
  }
  expect(await reply([Array.from({ length: 4000 }, () => [1, 0])])).toEqual({ why: 'unavailable', text: 'Handwriting is not available yet.' });
  expect(await reply([])).toEqual({ why: 'unavailable', text: 'Handwriting is not available yet.' });
});
