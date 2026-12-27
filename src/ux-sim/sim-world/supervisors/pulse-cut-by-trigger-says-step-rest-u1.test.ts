import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, triggerPulse } from './pulse-cut-by-trigger-says-step-rest-u1.js';

test('trigger expiry stops a pulse blocked in synchronous work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-pulse-'));
  try { await triggerPulse(root); } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

test('PR trigger graph retains its original timeout assertions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'trigger-pulse-pr-'));
  const scene = simWorldScenarios.find(s => s.id === 'PULSE-CUT-BY-TRIGGER-SAYS-STEP-REST-U1-PR-58707');
  try {
    expect(scene).toBeDefined();
    expect(await scene!.run({ universeRoot: root, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);
