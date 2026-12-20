import { expect, test } from 'bun:test';
import { replayPregateRecovery } from './stage-slots-pregate-cap-stuck.js';

test('pregate rechecks a host-bound freeze only with runnable demand and spare dispatch room', () => {
  expect(replayPregateRecovery()).toEqual({ frozen: true, tied: 8, stale: 8, recovered: 10, rows: ['kept', 'applied'], room: 11 });
});
