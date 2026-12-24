import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './child-harness-salvage-push-4.js';

test('GOAL-CHILD-HARNESS-SALVAGE-PUSH-4-PROOF', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'salvage-restart-'));
  const events: unknown[] = [];
  const head = process.env.ELANOUS_UNIVERSE_HEAD_SHA;
  const patch = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  process.env.ELANOUS_UNIVERSE_HEAD_SHA = 'a'.repeat(40);
  delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try {
    const ctx = { universeRoot, recorder: { event(_kind: string, data: unknown) { events.push(data); } } } as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      { exit: 17, state: 'budget', retained: true },
      { swept: true, drafts: 1, recovered: ['staged.txt', 'untracked.txt'] },
    ]);
  } finally {
    if (head === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA;
    else process.env.ELANOUS_UNIVERSE_HEAD_SHA = head;
    if (patch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
    else process.env.ELANOUS_UNIVERSE_PATCH_HASH = patch;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
