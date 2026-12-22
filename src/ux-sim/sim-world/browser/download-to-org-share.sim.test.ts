import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './download-to-org-share.js';
import type { SimWorldScenarioContext } from '../types.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = await mkdtemp(join(tmpdir(), 'browser-share-'));
  try {
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await scene.run(ctx)).toMatchObject({ ok: true });
  } finally { await rm(root, { recursive: true, force: true }); }
});
