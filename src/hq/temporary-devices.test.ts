import { expect, test } from 'bun:test';
import { defaultHqMovePorts } from './promote.js';
import { reconcileTemporaryDevices, type TemporaryDeviceSnapshot } from './temporary-devices.js';

test('rechecks the destination holds at cutover time and counts legacy PID devices', () => {
  const before: TemporaryDeviceSnapshot = {
    events: [
      { op: 'add', id: 'H-1', at: '2026-12-06T00:00:00Z', by: 'OP', owner: 'OP',
        cells: ['COMMITMENT-HYGIENE'], reason: 'Pause the sweep', unlock: 'Review completed',
        expiresAt: '2026-12-06T02:00:00Z' },
      { op: 'add', id: 'H-2', at: '2026-12-06T00:00:00Z', by: 'OP', owner: 'OP',
        cells: ['RAIL'], reason: 'Pause rollback', unlock: 'Review completed',
        expiresAt: '2026-12-06T00:30:00Z' },
    ],
    processes: '1 init\n',
  };
  const now = new Date('2026-12-06T01:00:00Z');
  expect(reconcileTemporaryDevices(before, structuredClone(before), now)).toEqual({
    sourcePids: [], destinationPids: [], activeHoldIds: ['H-1'], holdsMatch: true,
  });
  expect(reconcileTemporaryDevices(before, { events: before.events.slice(1),
    processes: '1 init\n  23 bash /tmp/commitment-hygiene-stop-watch.sh\n' }, now)).toEqual({
    sourcePids: [], destinationPids: [23], activeHoldIds: [], holdsMatch: false,
  });
});

test.each(['source', 'destination'] as const)('refuses a %s hold appended during reconciliation', async changingHost => {
  const to = 'sim-destination';
  const now = new Date('2026-12-06T01:00:00Z');
  const added = {
    op: 'add', id: 'H-1', at: now.toISOString(), by: 'OP', owner: 'OP',
    cells: ['COMMITMENT-HYGIENE'], reason: 'Pause the sweep', unlock: 'Review completed',
    expiresAt: '2026-12-06T02:00:00Z',
  } as const;
  let sourceReads = 0;
  let targetReads = 0;
  const ports = defaultHqMovePorts({
    lease: () => ({ holder: to, generation: 2, expired: false }),
    run: (_host, command) => {
      if (command.startsWith('ps ')) return { status: 0, stderr: '', stdout: '1 init\n' };
      const changed = ++targetReads === 2 && changingHost === 'destination';
      return { status: 0, stderr: '', stdout: changed ? JSON.stringify(added) : '' };
    },
  }, () => ({
    events: ++sourceReads === 2 && changingHost === 'source' ? [added] : [],
    processes: '1 init\n',
  }));

  expect(await ports.reconcileDevices({ to, direction: 'promote', dryRun: false, runId: 'sim', now }))
    .toEqual({ ok: false, measurement: 'Hold ledger changed during device reconciliation' });
});
