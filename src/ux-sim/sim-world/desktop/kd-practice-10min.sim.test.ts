import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './kd-practice-10min.js';

test('KD-PRACTICE-10MIN: first-screen Practice row (MICE · Design · three Management & site support choices) · project pick · seeded plain folder · own checks · done · seeds never overwritten', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'kd-practice-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.filter((e) => e.name === 'kd.practice.check').length).toBe(17);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 90_000);
