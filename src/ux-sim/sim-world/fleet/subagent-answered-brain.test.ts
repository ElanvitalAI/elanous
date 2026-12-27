import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './subagent-answered-brain.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'answered-brain-'));
  const head = process.env.ELANOUS_UNIVERSE_HEAD_SHA, patch = process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  process.env.ELANOUS_UNIVERSE_HEAD_SHA = '0123456789abcdef0123456789abcdef01234567';
  delete process.env.ELANOUS_UNIVERSE_PATCH_HASH;
  try { expect(await scene.run({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true }); }
  finally {
    if (head === undefined) delete process.env.ELANOUS_UNIVERSE_HEAD_SHA; else process.env.ELANOUS_UNIVERSE_HEAD_SHA = head;
    if (patch === undefined) delete process.env.ELANOUS_UNIVERSE_PATCH_HASH; else process.env.ELANOUS_UNIVERSE_PATCH_HASH = patch;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
