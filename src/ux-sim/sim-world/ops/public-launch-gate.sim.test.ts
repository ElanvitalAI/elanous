import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './public-launch-gate.js';

test('synthetic 0.4.7 receipts match the shipped launch gate and block a pre-gate post', async () => {
  const root = mkdtempSync(join(tmpdir(), 'public-launch-gate-047-'));
  try {
    const events: Array<{ kind: string; data: unknown }> = [];
    const scene = simWorldScenarios.find((row) => row.id === 'PUBLIC-LAUNCH-GATE-047');
    expect(scene).toBeDefined();
    const result = await scene!.run({
      universeRoot: root,
      recorder: {
        step: () => {},
        event: (kind: string, data: unknown) => events.push({ kind, data }),
      },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    const names = events
      .filter((row) => row.kind === 'public-launch-gate-047.check')
      .map((row) => (row.data as { name: string }).name);
    expect(names).toEqual([
      'artifact-sha-mismatch-blocks',
      'matching-artifacts-ready-but-unpublished',
      'pre-gate-post-blocked',
      'post-after-approval-published',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
