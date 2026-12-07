import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { CELL, simWorldScenarios } from './ambiguous-origin-main.js';

test('the real pregate script records the remote SHA and only the PR path', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-ambiguous-origin-main-'));
  const events = new Map<string, Record<string, unknown>>();
  const recorder = { event: (kind: string, data: Record<string, unknown>) => events.set(kind, data) };
  try {
    const ctx = { universeRoot, recorder } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    const collision = events.get('git.ref-collision')!;
    expect(collision).toMatchObject({ cell: CELL, shortRef: collision.stale });
    expect(collision.stale).not.toBe(collision.remote);
    expect(events.get('git.pregate-base')).toMatchObject({
      cell: CELL,
      base: collision.remote,
      files: ['pr-only.md'],
      failure: null,
    });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
