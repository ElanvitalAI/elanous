import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../supervisors/desktop-owned-update-real-entry-fu.js';
import type { SimWorldScenarioContext } from '../types.js';

test('installed app-owned CLI preserves its files when a lower release is offered', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'owned-update-'));
  try {
    const ctx = { universeRoot } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000); // source: 내부 문서 `SIMKIT` — an installed CLI runs in the isolated universe.
