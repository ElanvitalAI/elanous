import { expect, test } from 'bun:test';
import { acquireSlot, liveEntries, SLOT_KINDS, type SlotEntry, type SlotKind } from './index.js';
import { fileSlotPorts, loadTscRadiusPolicy } from './live.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exact legacy liveEntries predicate: the old writer ignores retainOnOwnerDeath.
// This is a negative compatibility contract, NOT proof mixed-version operation is safe.
test('legacy writer removes a protected dead owner and can admit another compiler', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tsc-mixed-'));
  try {
    const policy = { ...loadTscRadiusPolicy().slots, dir, memReserveGb: 1 };
    const ports = { ...fileSlotPorts(policy, () => {}, true), memory: () => ({ totalGb: 11, availableGb: 11 }) };
    const orphan: SlotEntry = { id: 'orphan', pid: 123456789, kind: 'land-full', gb: 10, startedAt: Date.now(), owner: 'dead-launcher', retainOnOwnerDeath: true };
    expect(ports.lock()).toBe(true);
    try { ports.write([orphan]); } finally { ports.unlock(); }
    expect(liveEntries([orphan], Date.now(), () => false, policy)).toEqual([orphan]);
    expect(acquireSlot('land-full', { pid: process.pid, owner: 'new', gb: 10 }, ports, policy, 0).ok).toBe(false);

    // The old acquireSlot writes this filtered list under the same lock before admission.
    expect(ports.lock()).toBe(true);
    try {
      // #51903 allows future kinds; an absent legacy lease produces NaN, as before.
      const isSlotKind = (k: string): k is SlotKind => (SLOT_KINDS as readonly string[]).includes(k);
      const legacyLeaseSec: Partial<Record<string, number>> = policy.leaseSec;
      const legacyLive = ports.read().filter((e) => ports.alive(e.pid) && isSlotKind(e.kind) && ports.now() - e.startedAt < (legacyLeaseSec[e.kind] ?? NaN) * 1000);
      expect(legacyLive).toEqual([]);
      ports.write(legacyLive);
    } finally { ports.unlock(); }
    expect(acquireSlot('land-full', { pid: process.pid, owner: 'new', gb: 10 }, ports, policy, 0).ok).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
