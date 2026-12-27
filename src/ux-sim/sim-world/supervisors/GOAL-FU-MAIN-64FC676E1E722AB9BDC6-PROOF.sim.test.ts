import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './GOAL-FU-MAIN-64FC676E1E722AB9BDC6-PROOF.js';

const id = 'GOAL-FU-MAIN-64FC676E1E722AB9BDC6-PROOF';

test('registered recovery scene checks NODE_ENV typecheck and mutation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-64fc-proof-'));
  try {
    const pack = readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors', `${id}.yaml`), 'utf8');
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors', `${id}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain(`id: ${id}`);
    expect(expected.entries[`supervisors/${id}`]?.expect).toBe('green');
    expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 360_000);

test('registered recovery scene proves repaired and removed NODE_ENV typechecks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-64fc-proof-'));
  try {
    const pack = readFileSync(join(import.meta.dir, '../../worlds/packs/supervisors', `${id}.yaml`), 'utf8');
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors', `${id}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain(`id: ${id}`);
    expect(expected.entries[`supervisors/${id}`]?.expect).toBe('green');
    expect(simWorldScenarios.map(scene => scene.id)).toEqual([id]);
    const result = await runSimWorlds({ worldId: 'supervisors', only: id, seed: 1, engine: 'both', stateRoot: root, runId: id, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 360_000);
