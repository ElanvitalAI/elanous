import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './goal-main-types-9f234f5abd5c-proof.js';
import { createTestRecorder } from '../test-support.js';

const repo = resolve(import.meta.dir, '../../../..');

test('merged proof executes both real scenarios and strict type checks', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-types-proof-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      world: 'supervisors', scenarioId: 'GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF', seed: 1,
      engine: 'legacy', universeRoot,
      recorder: createTestRecorder(name => events.push(name)),
      readProduct: path => readFileSync(join(repo, path), 'utf8'),
      random: () => 0.5,
      device: <T>(id: string): T => { throw new Error(`unexpected device: ${id}`); },
    });
    expect(result).toEqual({ ok: true });
    expect(events).toContain('main-types.checked');
    expect(events).toContain('main-types.typecheck-passed');
    const row = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/goal-main-types-9f234f5abd5c-proof.json'), 'utf8'));
    expect(row.entries['supervisors/GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF'].expect).toBe('green');
    expect(row.entries['supervisors/GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF'].productFiles).toEqual(['src/instance/spawn-elanous.ts', 'tsconfig.json']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
