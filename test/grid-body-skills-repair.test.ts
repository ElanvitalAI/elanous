import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../src/ux-sim/sim-world/supervisors/grid-body-skills.js';

for (const scene of simWorldScenarios) test(`supervisors/${scene.id}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-skills-'));
  try {
    const result = await scene.run({ universeRoot, recorder: { event() {} } } as never);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
