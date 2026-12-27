import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rtcu-reversible-mac-apfs-snapshot.js';

test('RTCU APFS snapshot rollback runs the real scene and records every green check', async () => {
  const scenario = simWorldScenarios.find(item => item.id === 'RTCU-REVERSIBLE-MAC-APFS-SNAPSHOT');
  expect(scenario).toBeDefined();
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-apfs-snapshot-'));
  const checks: { name: string; ok: boolean; observed: unknown }[] = [];
  try {
    const result = await scenario!.run({
      world: 'desktop',
      scenarioId: scenario!.id,
      engine: 'legacy',
      seed: 1,
      universeRoot,
      random: () => 0,
      device: () => { throw new Error('the APFS device is owned by the scene'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { event: (name: string, data: unknown) => { if (name === 'rtcu.apfs.check') checks.push(data as typeof checks[number]); } },
    } as unknown as SimWorldScenarioContext);
    expect(result).toEqual({ ok: true });
    expect(checks.map(check => check.name)).toEqual([
      'snapshot 1',
      'rollback 1',
      'failed VM restore invalidates result',
      'Parallels unavailable uses Azure x64',
      'VM attempts are serial',
      'dangerous install rolls back',
      'failed install is not success',
    ]);
    expect(checks.every(check => check.ok)).toBe(true);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('RTCU APFS proof is registered and HQ has the explicit tests-only body line', () => {
  const pack = readFileSync('src/ux-sim/worlds/packs/desktop/rtcu-reversible-mac-apfs-snapshot.yaml', 'utf8');
  const expected = JSON.parse(readFileSync('src/ux-sim/worlds/expect/desktop/rtcu-reversible-mac-apfs-snapshot.json', 'utf8')) as { entries: Record<string, { expect: string }> };
  const note = readFileSync('artifacts/pr-body-note.txt', 'utf8');
  expect(pack).toContain('id: RTCU-REVERSIBLE-MAC-APFS-SNAPSHOT');
  expect(expected.entries['desktop/RTCU-REVERSIBLE-MAC-APFS-SNAPSHOT']?.expect).toBe('green');
  expect(note).toContain('PR #57646');
  expect(note).toContain('Changes: tests only — this PR registers and asserts the existing APFS snapshot rollback proof without changing product behavior.');
});
