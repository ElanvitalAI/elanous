import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_BROWSER_RUNTIMES } from '../../../tool-runtime/desktop-browser-runtimes.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-CRED-RECIPES-PROOF.js';

test('credential recipe scene covers every synthetic case and detects disabled entry', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'credential-recipe-proof-'));
  const cases: string[] = [];
  const ctx = { universeRoot, recorder: { event: (_: string, data: { fault: string }) => cases.push(data.fault) } } as unknown as SimWorldScenarioContext;
  const runtime = DESKTOP_BROWSER_RUNTIMES.find(item => item.id === 'desktop_browser_credential_recipe')!;
  const original = runtime.run;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(cases).toEqual(['legacy', 'lost', 'denied', 'wrong', 'success']);
    // Pinned disabling mutation at the actual registered entry; the identical scene must turn red.
    runtime.run = async () => ({ ok: false, code: 'mutation-disabled', step: 0, captured: [], output: '{"ok":false,"code":"mutation-disabled","step":0,"captured":[]}' });
    const mutant = await simWorldScenarios[0]!.run(ctx);
    expect(mutant.ok).toBe(false);
  } finally {
    runtime.run = original;
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
