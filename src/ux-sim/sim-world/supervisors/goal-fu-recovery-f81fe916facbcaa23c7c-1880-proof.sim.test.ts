import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-fu-recovery-f81fe916facbcaa23c7c-1880-proof.js';

test('the recovery proof places a failed goal again and harvests its open PR', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'recovery-f81-proof-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'goal.placed-again', data: { id: 'FU-RECOVERY-F81FE916FACBCAA23C7C-1880', launches: 2, pr: 123 } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
