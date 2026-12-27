import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldScenarioContext } from '../types.js';
import { matchesExpectedTheme, replayThemeApplied, simWorldScenarios } from './design-theme-tokens.js';

test('replays design.theme.applied and compares the observed design state with the independent expected theme', async () => {
  const scenario = simWorldScenarios[0]!;
  const universeRoot = mkdtempSync(join(tmpdir(), 'design-theme-tokens-sim-'));
  const recorder = createSimWorldRecorder({ dir: universeRoot, world: 'desktop', scenario: scenario.id, engine: 'legacy', seed: 1 });
  const ctx: SimWorldScenarioContext = { universeRoot, world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, random: () => 0.5, device() { throw new Error('No devices'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder };
  try {
    expect(await scenario.run(ctx)).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('a different, empty, or oversized theme or scope cannot satisfy the independent expectation', () => {
  expect(matchesExpectedTheme(replayThemeApplied({ theme: 'rose', scope: { kind: 'organization', id: 'team/a' } }))).toBe(false);
  expect(matchesExpectedTheme(replayThemeApplied({ theme: 'nord-light', scope: { kind: 'organization', id: 'team/b' } }))).toBe(false);
  expect(matchesExpectedTheme(replayThemeApplied({ theme: '', scope: { kind: '', id: '' } }))).toBe(false);
  expect(matchesExpectedTheme(replayThemeApplied({ theme: `${'nord-light-'.repeat(256)}`, scope: { kind: 'organization', id: 'team/a' } }))).toBe(false);
  expect(matchesExpectedTheme(replayThemeApplied({ theme: 'nord-light', scope: { kind: 'organization', id: 'team/a' } }))).toBe(true);
});
