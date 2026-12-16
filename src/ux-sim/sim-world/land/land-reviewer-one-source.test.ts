import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './land-reviewer-one-source.js';
import type { SimWorldScenarioContext } from '../types.js';

test('land door scene: gemini-acp clear passes · GLM and unknown reviewers refused', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-reviewer-one-source-'));
  const events: Array<{ kind: string; data: Record<string, unknown> }> = [];
  try {
    const ctx = { universeRoot, recorder: { event: (kind: string, data: Record<string, unknown>) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.map(e => [e.data.case, e.data.rc])).toEqual([['gemini-acp-clear', 0], ['glm-verdict', 1], ['unknown-reviewer', 1]]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
