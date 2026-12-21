import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../instance/test-write-guard.js';
import { recordSlotCapacityPolicy, resourceLedgerPath } from '../../resource-ledger/resource-ledger.js';
import { lastRoomViewRead, resetRoomViewMemory } from '../../resource-ledger/room-view.js';
import { resetResourceFactsCache } from '../resource-facts/facts.js';
import { liveHostSlots, liveLaneHosts } from './live.js';

test('pregate lane reads the appended host capacity from the saved room view', () => {
  const dir = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'slot-room-'));
  const path = resourceLedgerPath(dir);
  const env = { ELANOUS_STATE_DIR: dir, RESOURCE_FACTS_LEDGER: path, RESOURCE_FACTS_POLICY: join(dir, 'policy.json') };
  const previous = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, env);
    expect(resourceLedgerPath()).toBe(path);
    writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: { worker: { roles: ['gate'] } } }));
    const capacity = () => liveLaneHosts('pregate').find(h => h.host === 'worker')?.capacity;
    const setCapacity = (value: number) => recordSlotCapacityPolicy({ kind: 'host', host: 'worker', capacity: value }, new Date(), path);
    setCapacity(3);
    expect(capacity()).toBe(3);

    // Read slots first after restart so the facts lookup cannot warm the view.
    resetRoomViewMemory();
    const offset = statSync(path).size;
    setCapacity(5);
    expect(liveHostSlots(Date.now()).capOf('worker')).toBe(5);
    expect(lastRoomViewRead()?.source).toBe('memo');
    expect(lastRoomViewRead()?.fromBytes).toBe(offset);
    expect(capacity()).toBe(5);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetResourceFactsCache();
    resetRoomViewMemory();
    rmSync(dir, { recursive: true, force: true });
  }
});
