import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './CLEAN-UP-YIELDS-TO-THE-INSTALL.js';
import { defaultPruneVersions, planVersionPrune } from '../../../cli/self-update.js';

test('deletion names do not count toward version retention', () => {
  const entries = ['.retired-old', '1.0.0-111111111111', '1.0.0-222222222222', '1.0.0-333333333333', '.deleting-old']
    .map((name, mtimeMs) => ({ name, mtimeMs }));
  const result = planVersionPrune(entries, '1.0.0-333333333333', '111111111', 1);
  expect(result).toEqual({ removed: ['.retired-old', '1.0.0-222222222222'], kept: ['1.0.0-111111111111', '1.0.0-333333333333'] });
});

test('the ordinary clean-up removes what a cut-off deletion left', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deleting-left-'));
  try {
    for (const name of ['1.0.0-333333333333', '.deleting-1.0.0-111111111111-x']) mkdirSync(join(dir, name));
    defaultPruneVersions({ current: '1.0.0-333333333333', daemonSha: '333333333', keep: 1 }, dir);
    expect(readdirSync(dir)).toEqual(['1.0.0-333333333333']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('cleanup yields to install, recovers a killed deletion, and reports start failure', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'cleanup-yields-'));
  try { await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never); }
  finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
