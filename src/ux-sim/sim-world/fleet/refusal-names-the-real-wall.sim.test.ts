// REFUSAL-NAMES-THE-REAL-WALL — the pack and the expectation must exist and stay green on two seeds.
import { test } from 'bun:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './refusal-names-the-real-wall.js';

const SCENE = 'REFUSAL-NAMES-THE-REAL-WALL';

test(`sim world pack holds ${SCENE}`, () => {
  const pack = readFileSync(join(import.meta.dir, '..', '..', 'worlds', 'packs', 'fleet', 'refusal-names-the-real-wall.yaml'), 'utf8');
  assert.ok(pack.includes(`id: ${SCENE}`), 'the pack names the scene');
  assert.ok(pack.includes('module: src/ux-sim/sim-world/fleet/refusal-names-the-real-wall.ts'), 'the pack points at the scene module');
});

test(`expectation for fleet/${SCENE} is green`, () => {
  const expect = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'worlds', 'expect', 'fleet', 'refusal-names-the-real-wall.json'), 'utf8'));
  assert.equal(expect.entries[`fleet/${SCENE}`].expect, 'green');
});

test(`${SCENE} stays green on two seeds`, async () => {
  const scenario = simWorldScenarios.find(s => s.id === SCENE);
  assert.ok(scenario, 'the scenario is exported');
  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `refusal-wall-s${seed}-`));
    const events: unknown[] = [];
    const out = await scenario!.run({ universeRoot, recorder: { event: (_kind: string, _data: unknown) => { events.push([_kind, _data]); } } } as never);
    assert.ok(out && (out as { ok: boolean }).ok, `seed ${seed} did not stay green`);
  }
});
