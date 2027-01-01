import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-fu-recovery-2e8025e470b4f0b47f4a-2220-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('failed pinned recovery is retried and harvested with an open PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'recovery-proof-'));
  try {
    const ctx = { universeRoot: root, recorder: { event: (name: string, data: unknown) => console.log(name, JSON.stringify(data)) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
