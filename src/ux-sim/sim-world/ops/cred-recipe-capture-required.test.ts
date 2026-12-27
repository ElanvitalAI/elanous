import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { DESKTOP_BROWSER_RUNTIMES } from '../../../tool-runtime/desktop-browser-runtimes.js';
import { exercise, simWorldScenarios } from './cred-recipe-capture-required.js';

for (const kind of ['missing', 'agent', 'idle', 'handed-off'] as const) {
  test(`credential recipe ${kind}`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'capture-test-'));
    try { await exercise({ universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext, kind); }
    finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('scene detects a disabled recipe runtime', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capture-mutant-'));
  const runtime = DESKTOP_BROWSER_RUNTIMES.find(item => item.id === 'desktop_browser_credential_recipe')!;
  const original = runtime.run;
  try {
    runtime.run = async () => ({ ok: true, captured: [], output: '{"ok":true,"captured":[]}' });
    const ctx = { universeRoot: root, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect((await simWorldScenarios[0]!.run(ctx)).ok).toBe(false);
  } finally { runtime.run = original; rmSync(root, { recursive: true, force: true }); }
});
