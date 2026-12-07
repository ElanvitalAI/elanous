import { expect, test } from 'bun:test';
import { startBoardRefresh, type BoardVisibility } from './board-terminal.js';

test('hidden boards drop refreshes and catch up when shown again', () => {
  let report: (visible: boolean) => void = () => {};
  const visibility: BoardVisibility = {
    subscribe(listener) {
      report = listener;
      report(false);
      return () => { report = () => {}; };
    },
  };
  let refreshes = 0;
  let paints = 0;
  const board = startBoardRefresh(() => { refreshes++; }, () => { paints++; }, { tickMs: 60_000, visibility });
  try {
    board.refresh();
    board.paint();
    expect([refreshes, paints]).toEqual([0, 0]);
    report(true);
    expect([refreshes, paints]).toEqual([1, 1]);
    report(true);
    expect([refreshes, paints]).toEqual([1, 1]);
    board.refresh();
    expect([refreshes, paints]).toEqual([2, 2]);
    report(false);
    board.refresh();
    board.paint();
    expect([refreshes, paints]).toEqual([2, 2]);
    report(true);
    expect([refreshes, paints]).toEqual([3, 3]);
  } finally {
    board.dispose();
  }
  report(true);
  board.refresh();
  expect([refreshes, paints]).toEqual([3, 3]);
});
