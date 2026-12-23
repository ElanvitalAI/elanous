import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import { acquireSlot } from '../../../kit/tsc-radius/index.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './b9-slot-ledger-counts-unknown-kinds.js';

test('unknown slots are counted and preserved through the typecheck entrance', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'b9-slots-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('malformed future entries retain strict and diagnostic read behavior', async () => {
  const root = mkdtempSync(join(tmpdir(), 'b9-invalid-'));
  try {
    const policy = loadTscRadiusPolicy();
    policy.slots.dir = root;
    const strict = fileSlotPorts(policy.slots, () => {}, true);
    const diagnostic = fileSlotPorts(policy.slots, () => {});
    const ledger = join(root, 'ledger.json');
    const valid = { id: 'id', owner: 'owner', pid: process.pid, kind: 'future', gb: 1, startedAt: 1 };
    for (const key of ['id', 'owner', 'pid', 'gb', 'startedAt'] as const) {
      const entry: Partial<typeof valid> = { ...valid };
      delete entry[key];
      const content = JSON.stringify([entry]);
      writeFileSync(ledger, content);
      expect(() => strict.read()).toThrow();
      expect(diagnostic.read()).toEqual([]);
      expect(withTscSlot('affected', 'test', () => 'ran', () => {}, 'tsc', 0, { policy, ports: strict })).toHaveProperty('refused');
      expect(readFileSync(ledger, 'utf8')).toBe(content);
    }
    expect(() => acquireSlot('future' as never, { pid: process.pid, owner: 'test' }, strict, policy.slots, 0)).toThrow('unknown slot kind');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
