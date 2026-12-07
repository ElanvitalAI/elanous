import { expect, test } from 'bun:test';
import { CELL, runSeatDisplayScene } from './seat-display-no-hand-emoji.js';

test(`${CELL}: six HND seats distinguish seat names from approval status`, async () => {
  expect(await runSeatDisplayScene({ event() {} })).toEqual({ ok: true });
});
