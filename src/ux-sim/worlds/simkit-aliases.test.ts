import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../sim-world/nexus/apps-numbers-visits-speed.js';

test('the numbers alias runs the real metrics scene', async () => {
  const aliases = JSON.parse(readFileSync('src/ux-sim/worlds/simkit-aliases.json', 'utf8')) as Record<string, string>;
  expect(aliases['supervisors/CAUSE-ELSEWHERE-4D531639AB']).toBe('nexus/APPS-NUMBERS-VISITS-SPEED');
  expect(aliases['supervisors/CAUSE-ELSEWHERE-4D531639AB-C1']).toBe('nexus/APPS-NUMBERS-VISITS-SPEED');
  expect(aliases['supervisors/CAUSE-ELSEWHERE-4D531639AB-C2']).toBe('nexus/APPS-NUMBERS-VISITS-SPEED');
  expect(simWorldScenarios.map((scenario) => scenario.id)).toEqual(['APPS-NUMBERS-VISITS-SPEED']);

  const root = mkdtempSync(join(tmpdir(), 'numbers-alias-')); // source: #67167
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot: root,
      seed: 1, // source: #67167
      recorder: { event() {} },
    } as never);
    expect(result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000); // source: #67167
