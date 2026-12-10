import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { CELL, simWorldScenarios } from './land-repair-41893-audit.js';

test('non-destructive PR #41893 equivalence audit confirms origin/main does not supersede', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-land-repair-41893-audit-'));
  const events = new Map<string, Record<string, unknown>>();
  const recorder = { event: (kind: string, data: Record<string, unknown>) => events.set(kind, data) };
  try {
    const ctx = { universeRoot, recorder } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('audit.main-check')).toMatchObject({
      cell: CELL,
      mainSha: '84a2044e6d69e9b54b6aebb57f1eb238c4fd4760',
      prHeadSha: 'dfeaa3824e4f1523f0d3cbc98e0c154815e92fb3',
      mergeBaseSha: 'da934d295c25f08cbcf244bce51175a0b671e5c3',
      hasUseAccessor: false,
      hasCreditAccessor: false,
      superseded: false,
    });
    expect(events.get('audit.behavior-gap')).toMatchObject({
      cell: CELL,
      picked: { review: 'codex-default', judge: 'codex-default', implementation: 'codex-default' },
      rotationReason: 'credits-allowed',
      rotationTo: null,
      byBalance: ['default', 'beta', 'alpha'],
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
