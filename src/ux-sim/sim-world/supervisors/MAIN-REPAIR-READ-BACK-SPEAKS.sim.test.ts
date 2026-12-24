import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-REPAIR-READ-BACK-SPEAKS.js';

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'main-read-back-')));
  try {
    const ctx = { universeRoot, random: Math.random, recorder: { event() {}, step() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
