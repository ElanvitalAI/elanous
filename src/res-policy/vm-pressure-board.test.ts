import { describe, expect, test } from 'bun:test';
import { guardianBoardLine } from './shadow-cards.js';

describe('VM pressure board visibility', () => {
  test('includes the target, reason, result and estimated cost without inventing a cost', () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const state = { lastTick: { at: now.toISOString(), mode: 'shadow', findings: [], vm: [{ host: 'fake-vm', action: 'start', detail: 'pregate pressure', executed: false }] }, vmSpentTodayUsd: 1.25 };
    const line = guardianBoardLine(state as any, now);
    expect(line).toContain('fake-vm');
    expect(line).toContain('pregate pressure');
    expect(line).toContain('not executed');
    expect(line).toContain('$1.25');
    const unknown = guardianBoardLine({ ...state, vmSpentTodayUsd: undefined } as any, now);
    expect(unknown).toContain('spend estimate unknown');
  });
});
