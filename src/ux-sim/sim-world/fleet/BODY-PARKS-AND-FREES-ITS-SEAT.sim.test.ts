import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './BODY-PARKS-AND-FREES-ITS-SEAT.js';

test('one command empties a server, and each goal goes on once elsewhere', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'parked-'));
  try {
    const ctx = { universeRoot, recorder: { event: () => {}, step: () => {} } } as unknown as SimWorldScenarioContext;
    const r = await simWorldScenarios[0]!.run(ctx);
    for (const w of r.ok ? [] : JSON.parse(r.diff!) as unknown[]) console.error(JSON.stringify(w));
    expect(r.ok).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 300_000); // 출처: 13 cases of 3 to 5 s, 70 s on a loaded server (12-23)
