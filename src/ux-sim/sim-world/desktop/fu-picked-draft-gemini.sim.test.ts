import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './fu-picked-draft-gemini.js';

test('Gemini scene escapes the runner fake and restores its mode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gemini-scene-'));
  const mode = process.env.ELANOUS_LLM_MODE;
  const fetch = globalThis.fetch;
  const key = process.env.GEMINI_API_KEY;
  const events: string[] = [];
  try {
    process.env.ELANOUS_LLM_MODE = 'fake';
    const ctx = { universeRoot: root, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    // not-policy: This module exports its single scene first.
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
    expect(events).toContain('gemini.scripted');
    expect(process.env.ELANOUS_LLM_MODE).toBe('fake');
    expect(globalThis.fetch).toBe(fetch);
    expect(process.env.GEMINI_API_KEY).toBe(key);
  } finally {
    if (mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = mode;
    rmSync(root, { recursive: true, force: true });
  }
});
