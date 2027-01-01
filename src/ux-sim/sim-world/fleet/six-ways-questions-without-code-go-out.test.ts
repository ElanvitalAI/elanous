import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './six-ways-questions-without-code-go-out.js';
import type { SimWorldScenarioContext } from '../types.js';

test('scene has an explicit expectation row', () => {
  const file = new URL('../../worlds/expect/fleet/six-ways-questions-without-code-go-out.json', import.meta.url);
  const row = JSON.parse(readFileSync(file, 'utf8')).entries['fleet/SIX-WAYS-QUESTIONS-WITHOUT-CODE-GO-OUT'];
  expect(row.expect).toBe('green');
});

for (const seed of [1, 2, 3]) test(`question ground scene seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'question-ground-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    const outcome = await simWorldScenarios[0]!.run(ctx);
    expect(outcome).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
