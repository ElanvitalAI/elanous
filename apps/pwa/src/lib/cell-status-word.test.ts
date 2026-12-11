// TERMINAL-MODE-LEDGER · TERMINAL-MOD — the terminal cell header shows ONE status word (working / waiting /
// needs-you) folded from the daemon's pane status. This focused file pins the new coarse word for EVERY PaneState
// and guards that the nonterminal vocabulary (dot · per-state label · reason) is preserved exactly as it was.
import { expect, test } from 'bun:test';
import { cellStatusView, cellStatusWord } from './cell-layout';

test('TERMINAL-MODE-LEDGER: every daemon PaneState folds to exactly one of working / waiting / needs-you', () => {
  expect(cellStatusWord({ state: 'running', reason: '' })).toBe('working');
  expect(cellStatusWord({ state: 'needs-approval', reason: '' })).toBe('needs-you');
  expect(cellStatusWord({ state: 'needs-reply', reason: '' })).toBe('needs-you');
  expect(cellStatusWord({ state: 'error-loop', reason: '' })).toBe('needs-you');
  expect(cellStatusWord({ state: 'idle', reason: '' })).toBe('waiting');
  expect(cellStatusWord({ state: 'done', reason: '' })).toBe('waiting');
  expect(cellStatusWord(undefined)).toBeNull();
});

test('nonterminal behavior preserved: cellStatusView keeps the dot · label · reason vocabulary as it was', () => {
  expect(cellStatusView({ state: 'running', reason: '' })).toEqual({ dot: 'running', label: 'Running', reason: '' });
  expect(cellStatusView({ state: 'needs-approval', reason: 'screen: Enter to confirm · Esc to cancel' })).toEqual({ dot: 'need', label: 'Waiting for approval', reason: 'screen: Enter to confirm · Esc to cancel' });
  expect(cellStatusView({ state: 'needs-reply', reason: '' })).toEqual({ dot: 'need', label: 'Waiting for you', reason: '' });
  expect(cellStatusView({ state: 'error-loop', reason: '' })).toEqual({ dot: 'need', label: 'Stuck in a loop', reason: '' });
  expect(cellStatusView({ state: 'idle', reason: '' })).toEqual({ dot: 'idle', label: 'Idle', reason: '' });
  expect(cellStatusView({ state: 'done', reason: '' })).toEqual({ dot: 'ok', label: 'Done', reason: '' });
  expect(cellStatusView(undefined)).toBeNull();
});
