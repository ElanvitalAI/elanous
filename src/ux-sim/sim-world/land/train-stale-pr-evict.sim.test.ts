import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './train-stale-pr-evict.js';

test('TRAIN-STALE-PR-EVICT: old PR refused 3× same cause leaves the queue → BRD row · new / mixed / unknown-age PRs board · same head not re-admitted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stale-evict-'));
  try {
    const r = await simWorldScenarios[0]!.run({ universeRoot: dir, recorder: { event: () => {} } } as never);
    expect([r.ok, (r as { diff?: string }).diff ?? '']).toEqual([true, '']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
