import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './res-onboard-darwin-detect.js';
import type { SimWorldScenarioContext } from '../types.js';

test('RES-ONBOARD-DARWIN-DETECT registers a returning macOS host with Docker installed', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'darwin-onboard-'));
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot,
      recorder: { event() {} },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
