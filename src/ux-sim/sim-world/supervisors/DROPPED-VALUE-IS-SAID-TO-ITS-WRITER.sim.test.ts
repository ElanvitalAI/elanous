import { expect, spyOn, test } from 'bun:test';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exercise } from './DROPPED-VALUE-IS-SAID-TO-ITS-WRITER.js';
test('drop messages, retry and durable cursor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-drop-'));
  try { await exercise(root); } finally { rmSync(root, { recursive: true, force: true }); }
});

test('failed store open fails the scenario and restores the runtime root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ops-drop-open-'));
  const original = process.env.ELANOUS_RUNTIME_ROOT;
  const open = spyOn(OpsValueStore, 'open').mockReturnValue(null);
  try {
    await expect(exercise(root)).rejects.toThrow('Failed to open the ops value store');
    expect(process.env.ELANOUS_RUNTIME_ROOT).toBe(original);
  } finally {
    open.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
