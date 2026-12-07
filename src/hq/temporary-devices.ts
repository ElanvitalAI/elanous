import { isDeepStrictEqual } from 'node:util';
import { foldHolds, type HoldEvent } from '../hold-ledger/hold-ledger.js';

export const DEVICES_RECONCILE_NODE = 'devices-reconcile';

export interface TemporaryDeviceSnapshot {
  readonly events: readonly HoldEvent[];
  /** Full output of a successful ps -axww -o pid= -o command= census. */
  readonly processes: string;
}

export interface TemporaryDeviceReceipt {
  readonly sourcePids: readonly number[];
  readonly destinationPids: readonly number[];
  readonly activeHoldIds: readonly string[];
  readonly holdsMatch: boolean;
}

// Process names for the legacy temporary stop and rollback hold devices.
// Scheduled hygiene sweeps and the registered rail canary itself are outside this census.
const legacyDevice = /(?:^|[\s/])(?:commitment-hygiene-(?:stop|pause)(?:-watch(?:er)?)?|(?:rail-)?canary-rollback-hold)(?:\.(?:sh|ts|mjs))?(?=\s|$)/i;

function devicePids(processes: string): number[] {
  const rows = processes.trim().split('\n');
  return rows.flatMap(row => {
    const match = /^\s*([1-9][0-9]*)\s+(.+)$/.exec(row);
    if (!match) throw new Error('Temporary device process census is missing or malformed');
    return legacyDevice.test(match[2]!) ? [Number(match[1])] : [];
  });
}

export function parseTemporaryHoldEvents(text: string): HoldEvent[] {
  return text.split('\n').filter(line => line.trim()).map(line => {
    const event = JSON.parse(line) as HoldEvent;
    if (!event?.id || !event.by || !Number.isFinite(Date.parse(event.at))) {
      throw new Error('Temporary device hold ledger contains an invalid event');
    }
    switch (event.op) {
      case 'add':
        if (!event.owner || !Array.isArray(event.cells) || !event.cells.length || !event.unlock
          || !Number.isFinite(Date.parse(event.expiresAt))) throw new Error('Temporary device hold row is incomplete');
        break;
      case 'narrow': case 'lift': case 'expire': break;
      default: throw new Error('Temporary device hold ledger contains an unknown operation');
    }
    return event;
  });
}

export function reconcileTemporaryDevices(
  source: TemporaryDeviceSnapshot, destination: TemporaryDeviceSnapshot, now: Date,
): TemporaryDeviceReceipt {
  const before = foldHolds(source.events, now);
  const after = foldHolds(destination.events, now);
  return {
    sourcePids: devicePids(source.processes),
    destinationPids: devicePids(destination.processes),
    activeHoldIds: after.filter(hold => hold.state === 'active').map(hold => hold.id),
    holdsMatch: isDeepStrictEqual(before, after),
  };
}
