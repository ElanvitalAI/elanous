import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { CELL, simWorldScenarios } from './land-repair-40558-audit.js';

test('non-destructive PR #40558 audit verifies main gap and merge-tree conflict without touching PR branch', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-repair-40558-audit-'));
  const events = new Map<string, Record<string, unknown>>();
  const recorder = { event: (kind: string, data: Record<string, unknown>) => events.set(kind, data) };
  try {
    const ctx = {
      universeRoot,
      recorder,
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('audit.main-check')).toMatchObject({
      cell: CELL,
      prHeadSha: '2bf1b2745c7f76c7b555648d99bd55ef10dd174c',
      mergeBaseSha: '589a7feab09d43d6aab0fac498e58b3100545c7c',
      missingOnMainCount: 3,
      cliProposalShowMissing: true,
      mentionsConflictPath: true,
    });
    const mergeEvent = events.get('audit.merge-tree')!;
    expect(mergeEvent.prHeadAfter).toBe(mergeEvent.prHeadBefore);
    expect(mergeEvent).toMatchObject({ cell: CELL, exitCode: 1, conflicted: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
