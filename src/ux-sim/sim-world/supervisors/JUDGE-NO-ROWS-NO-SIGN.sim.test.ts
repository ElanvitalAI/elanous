import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './JUDGE-NO-ROWS-NO-SIGN.js';

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'judge-no-rows-'));
  try {
    const recorder = { event() {} } as unknown as SimWorldScenarioContext['recorder'];
    expect(await simWorldScenarios[0]!.run({ world: 'supervisors', scenarioId: 'JUDGE-NO-ROWS-NO-SIGN', engine: 'legacy', seed: 1, universeRoot, random: () => 0,
      device: () => { throw new Error('no device'); }, recorder })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
