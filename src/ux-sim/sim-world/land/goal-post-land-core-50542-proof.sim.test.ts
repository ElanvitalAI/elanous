import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import scenario, { simWorldScenarios } from './goal-post-land-core-50542-proof.js';

test('real inbox doors keep instance-only failures open', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'post-land-50542-'));
  try {
    const result = await scenario({ tmpDir });
    expect(result.checks).toHaveLength(4);
    expect(result.checks[0]?.pass).toBe(true);
    expect(result.checks[1]?.pass).toBe(true);
    expect(result.checks[2]?.pass).toBe(true);
    expect(result.checks[3]?.pass).toBe(true);
    expect(result.verdict).toBe('pass');
  } finally { rmSync(tmpDir, { recursive: true, force: true }); }
}, 60_000);

test('world scene preserves both sets of recovery checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'post-land-world-'));
  try {
    const scene = simWorldScenarios[0]!;
    const ctx = { universeRoot, scenarioId: scene.id, recorder: { event() {} } } as unknown as Parameters<typeof scene.run>[0];
    const result = await scene.run(ctx);
    expect(result.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
