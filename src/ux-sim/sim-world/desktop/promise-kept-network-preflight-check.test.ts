import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './promise-kept-network-preflight-check.js';
import { undeclaredToolMissing } from '../scene-tools.js';
import type { SimWorldScenarioContext } from '../types.js';

test('without either PowerShell runtime the scene is unmeasured, not green', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preflight-no-powershell-'));
  const oldPath = process.env.PATH;
  const events: string[] = [];
  try {
    process.env.PATH = dir;
    const ctx = { seed: 1, universeRoot: dir, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('scene unexpectedly green');
    expect(undeclaredToolMissing(result.diff)).toMatch(/[Tt]ool missing: (pwsh|powershell)/) ;
    expect(events).toContain('network-preflight-powershell-not-measured');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
