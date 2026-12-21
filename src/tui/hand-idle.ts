import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../kit/ops-values/reader.js';
import { activeWipSeats, cellWriterLeasePath, isLease } from '../nexus/cell-writer-lease.js';
import { ENV_EVENT_PANE, ENV_EVENT_SOCKET } from '../agent-events/protocol.js';
import { requestEls } from '../els/client.js';

export function handIdlePolicy(stateRoot?: string) {
  return { ms: opsNumber('hand-idle.yaml#idle_minutes', stateRoot) * 60_000,
    cpu: opsNumber('hand-idle.yaml#cpu_percent', stateRoot) };
}

// The HQ ledger is authoritative even for a hand on another host. A missing or torn ledger cannot grant a park.
export function leaseQuiet(seat: string, root: string, now = Date.now()) {
  const { readPriorityOrder } = require('../steward/space/work-next-cli.js') as typeof import('../steward/space/work-next-cli.js');
  if (Object.values(readPriorityOrder(root).hints ?? {}).some(h => h.seat.toUpperCase() === seat && Date.parse(h.until) > now)) return false;
  const path = cellWriterLeasePath(root);
  const rows = readFileSync(path, 'utf8').split('\n').filter(s => s.trim()).map(line => {
    const row: unknown = JSON.parse(line);
    if (!isLease(row)) throw new Error('Invalid work lease');
    return row;
  });
  const since = now - handIdlePolicy(root).ms;
  // An unclosed lease that timed out during this window still resets the idle clock.
  return !activeWipSeats(rows, since).has(seat) && !rows.some(r => r.seat.split('/')[0]?.toUpperCase() === seat &&
    [r.startedAt, r.endedAt, r.lastReceiptAt].some(t => t && !(Date.parse(t) < since)));
}

export async function paneStatus() {
  const pane = process.env[ENV_EVENT_PANE], socket = process.env[ENV_EVENT_SOCKET];
  if (!pane || !socket) return;
  const result = await requestEls(socket, { op: 'status', pane });
  if (!result.exitCode) return JSON.parse(result.message);
}

type Status = { pid?: number; attached?: boolean; state?: string; personKeyAt?: number; machineInputAt?: number; inputEmpty?: boolean };
export async function parkIdleHand(p: {
  quiet: () => boolean; leaseFree: () => Promise<boolean>; status: () => Promise<Status | undefined>;
  save: () => void; now: () => number; ms: number;
}) {
  if (!p.quiet() || await p.leaseFree() !== true) return false;
  const row = await p.status();
  if (row?.pid !== process.pid || row.attached !== false || row.state !== 'idle' || row.inputEmpty !== true ||
      !(Math.max(row.personKeyAt ?? 0, row.machineInputAt ?? 0) < p.now() - p.ms) || !p.quiet()) return false;
  p.save();
  return true;
}

// Session messages are durable already. Only the same seat's next owner consumes its one-shot pointer.
export function parkedSeat(root: string, seat: string) {
  const path = join(root, 'parked-' + seat + '.json');
  return {
    save(id: string) {
      const tmp = path + '.' + process.pid;
      writeFileSync(tmp, JSON.stringify({ id, cwd: process.cwd() }), { mode: 0o600 });
      renameSync(tmp, path);
    },
    resume(resolve: (id: string) => string | null | undefined) {
      try {
        const row = JSON.parse(readFileSync(path, 'utf8'));
        if (row.cwd !== process.cwd() || typeof row.id !== 'string' || resolve(row.id) !== row.id) return;
        unlinkSync(path);
        return row.id as string;
      } catch { return; }
    },
  };
}
