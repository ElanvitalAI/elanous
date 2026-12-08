import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { scenario } from './review-cap-10074-preflight.js';

test('read-only preflight confirms bare repository root without editing files or invoking review', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-cap-10074-preflight-'));
  const events: Array<{ name: string; value: unknown }> = [];
  try {
    const ctx = {
      world: 'elan',
      scenarioId: 'REVIEW-CAP-10074-PREFLIGHT',
      seed: 1,
      engine: 'sim-world',
      universeRoot: root,
      recorder: { event: (name: string, value: unknown) => events.push({ name, value }) },
      random: () => 0.5,
      device: () => {
        throw new Error('unexpected device');
      },
    } as unknown as SimWorldScenarioContext;

    expect(await scenario.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      {
        name: 'preflight.repo-root',
        value: {
          templatePack: 'graphs/loop-agents/_templates/scale-capsule-task/pack.yaml',
          bareConfirmed: true,
          bareIsBare: 'true',
          bareGitDir: '.',
          nonBareRejected: true,
          reviewCalls: 0,
          editedFiles: 0,
        },
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
