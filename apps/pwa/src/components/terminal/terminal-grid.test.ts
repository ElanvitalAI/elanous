import { expect, jest, test } from 'bun:test';
import { createSettledGrid } from './terminal-grid';

test('a place that grows in steps gives one size, a closed one gives none', async () => {
  jest.useFakeTimers();
  try {
    const place = { clientWidth: 0, clientHeight: 400 }; const fits: number[] = [];
    const grid = createSettledGrid(place, () => { fits.push(place.clientWidth); });
    for (const width of [0, 17, 131, 548, 550]) { place.clientWidth = width; grid.changed(); jest.advanceTimersByTime(16); }
    expect(fits).toEqual([]); expect(grid.fitted).toBe(false);
    jest.advanceTimersByTime(200);
    expect(fits).toEqual([550]); expect(grid.fitted).toBe(true); expect(await grid.ready).toBe(true);
    for (const width of [300, 60, 9, 0]) { place.clientWidth = width; grid.changed(); jest.advanceTimersByTime(16); }
    jest.advanceTimersByTime(5_000);
    expect(fits).toEqual([550]); expect(grid.fitted).toBe(false);
    grid.dispose();
  } finally { jest.useRealTimers(); }
});

test('a terminal nobody sees starts all the same, without a size', async () => {
  jest.useFakeTimers();
  try {
    const grid = createSettledGrid({ clientWidth: 0, clientHeight: 0 }, () => { throw new Error('fitted'); });
    jest.advanceTimersByTime(1_000);
    expect(await grid.ready).toBe(false);
    grid.dispose();
  } finally { jest.useRealTimers(); }
});
