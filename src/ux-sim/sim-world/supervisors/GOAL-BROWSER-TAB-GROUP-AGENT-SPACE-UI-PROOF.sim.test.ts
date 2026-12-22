import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-BROWSER-TAB-GROUP-AGENT-SPACE-UI-PROOF.js';
import type { SimWorldScenarioContext } from '../types.js';

test('two browser space groups render and support human takeover', async () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-tab-groups-'));
  try {
    const ctx = { universeRoot: root, seed: 1, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
