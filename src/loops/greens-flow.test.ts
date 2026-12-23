import { expect, spyOn, test } from 'bun:test';
import * as checklist from '../release-loop/checklist.js';
import * as currentVersion from '../ops-dashboard/current-version.js';
import { liveThroughputSnapshot } from './throughput-controller-live.js';
import { countGreenTransitions } from './greens-flow.js';

test('throughput counts yellow-to-green history, not green inventory', async () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const board = { items: Array.from({ length: 16 }, (_, i) => ({ id: `C${i}`, status: 'green', updatedAt: now.toISOString() })), history: [
    { at: '2026-12-01T11:30:00Z', field: 'status', from: 'yellow', to: 'green' },
  ] } as unknown as checklist.Checklist;
  const a = spyOn(checklist, 'listChecklist').mockReturnValue(board);
  const b = spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({ version: '0.4.25' } as ReturnType<typeof currentVersion.resolveCurrentVersion>);
  try {
    const snapshot = await liveThroughputSnapshot({ stateRoot: '/nonexistent/flow-test', seatState: '/nonexistent/flow-test' }, now, { situationOnly: true, panes: async () => [], handPool: async () => [] });
    expect(snapshot.greensLastHour).toBe(1);
  } finally { a.mockRestore(); b.mockRestore(); }
}, 60_000);

test('transition window includes its boundary and excludes future and unrelated changes', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const row = (at: string, from: string, to: string, field = 'status') => ({ at, from, to, field }) as checklist.ChecklistHistory;
  expect(countGreenTransitions([], now)).toBe(0);
  expect(countGreenTransitions([
    row('2026-12-01T11:00:00Z', 'yellow', 'green'),
    row('2026-12-01T10:59:59Z', 'yellow', 'green'),
    row('2026-12-01T12:00:01Z', 'yellow', 'green'),
    row('invalid', 'yellow', 'green'), row('2026-12-01T11:30:00Z', 'red', 'green'),
    row('2026-12-01T11:30:00Z', 'yellow', 'green', 'owner'),
  ], now)).toBe(1);
});
