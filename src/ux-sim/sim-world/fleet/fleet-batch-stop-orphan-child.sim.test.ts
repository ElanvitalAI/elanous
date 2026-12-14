import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fleet-batch-stop-orphan-child.js';

test('FLEET-BATCH-STOP-ORPHAN-CHILD: SIGINT reaps two SIGTERM-ignoring harness trees in 10s with no orphan or worktree', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-fleet-stop-orphan-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    universeRoot,
    recorder: { step: () => {}, event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['FLEET-BATCH-STOP-ORPHAN-CHILD']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.find((e) => e.kind === 'fleet-batch.stop-orphan-child.observed')?.data).toMatchObject({
      liveTrees: 0, orphans: 0, worktreesLeft: 0, states: ['stopped', 'stopped'],
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 30_000);
