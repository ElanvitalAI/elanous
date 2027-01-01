import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './sim-world/release/CORE-FINDINGS-OTHER-7.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'CORE-FINDINGS-OTHER-7';
const modulePath = 'src/ux-sim/sim-world/release/CORE-FINDINGS-OTHER-7.ts';
const packPath = 'src/ux-sim/worlds/packs/release/core-findings-other-7.yaml';
const expectPath = 'src/ux-sim/worlds/expect/release/core-findings-other-7.json';

test('core findings other-7 proof is registered and green on both SimKit engines', async () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'release',
    scenarios: [{ id, module: modulePath }],
  });
  const table = JSON.parse(readFileSync(expectPath, 'utf8'));
  expect(table.entries[`release/${id}`]).toEqual({
    expect: 'green',
    greenSince: `2026-12-28 ${id}`,
    reason: 'CORE-FINDINGS-OTHER-7 · 0.4.32 · U1: the matching-key artifacts are passed to the actual publish verification path (the desktop-feed-publish graph · plan → route → upload → verify-cdn) and accepted — the pinned DESKTOP-FEED-SIGNING-KEY-WIRING scenario records the acceptance; E1: every check the pinned scenario makes today is still made.',
    productFiles: ['scripts/release-loop/desktop-feed-publish.ts', 'scripts/release-loop/desktop-win-feed-stage.ts'],
  });

  const stateRoot = mkdtempSync(join(tmpdir(), 'core-findings-other-7-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'core-findings-other-7-proof',
      worldId: 'release',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectFile: expectPath,
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
