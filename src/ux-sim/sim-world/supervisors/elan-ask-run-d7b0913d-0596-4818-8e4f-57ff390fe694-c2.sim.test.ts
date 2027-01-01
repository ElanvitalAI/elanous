import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './elan-ask-run-d7b0913d-0596-4818-8e4f-57ff390fe694-c2.js';

test('HEAL entry round completes with made-up inputs within three minutes', async () => {
  const universeRoot = mkdtempSync(`${tmpdir()}/heal-entry-round-`);
  try {
    const ctx = { universeRoot, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
