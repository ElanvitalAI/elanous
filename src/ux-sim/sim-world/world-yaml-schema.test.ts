// SIM-WORLD-YAML-SCHEMA (0.4.13 P1 · Elanous Sim product):
// Verifies:
//   1. Public versioned YAML schema linter passes 100% of existing `src/ux-sim/worlds/**/*.yaml` worlds.
//   2. Malformed worlds, unsupported schema versions, duplicate scenario IDs, and path traversal fail closed.
//   3. External user sample world (`docs/examples/simulation-kit/worlds/user-sample-world.yaml`) passes
//      schema lint and runs green across 5 seeds x 2 engines (legacy + graph) with zero core file edits.

import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { SIM_WORLD_PACK_ROOT } from './kernel.js';
import {
  lintSimWorldDirectory,
  lintSimWorldYaml,
  runDeclarativeUserWorld,
  SIM_WORLD_YAML_JSON_SCHEMA,
  SIM_WORLD_YAML_SCHEMA_VERSION,
} from './world-yaml-schema.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SAMPLE_USER_WORLD = join(REPO_ROOT, 'docs/examples/simulation-kit/worlds/user-sample-world.yaml');

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

describe('SIM-WORLD-YAML-SCHEMA (0.4.13 P1): public world YAML schema, full lint & zero-core-edit user runner', () => {
  test('schema linter passes every existing built-in world YAML under src/ux-sim/worlds', () => {
    expect(SIM_WORLD_YAML_JSON_SCHEMA.properties.schema.const).toBe(SIM_WORLD_YAML_SCHEMA_VERSION);
    const report = lintSimWorldDirectory(SIM_WORLD_PACK_ROOT);
    expect(report.failures).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.results.some((r) => r.world === 'memory' && r.format === 'module-pack')).toBe(true);
    expect(report.results.some((r) => r.world === 'smart-merge' && r.format === 'module-pack')).toBe(true);
    expect(report.results.some((r) => r.world === 'secret-export-import' && r.format === 'declarative-world')).toBe(true);
  });

  test('sample user world passes schema lint and executes green across 5 deterministic seeds x both engines with zero core edits', () => {
    const raw = readFileSync(SAMPLE_USER_WORLD, 'utf8');
    const lint = lintSimWorldYaml(raw, 'user-sample-world.yaml');
    expect(lint).toEqual({
      ok: true,
      file: 'user-sample-world.yaml',
      format: 'user-world',
      world: 'user-sample-onboarding',
      schemaVersion: 1,
      scenarioCount: 2,
      errors: [],
    });

    const summary = runDeclarativeUserWorld(SAMPLE_USER_WORLD, {
      seeds: [1, 2, 3, 4, 5],
      engine: 'both',
    });
    expect(summary.ok).toBe(true);
    expect(summary.world).toBe('user-sample-onboarding');
    expect(summary.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(summary.engines).toEqual(['legacy', 'graph']);
    expect(summary.passed).toBe(20);
    expect(summary.failed).toBe(0);
    expect(summary.rows.every((r) => r.verdict === 'pass' && r.failureReason === null)).toBe(true);
  });

  test('rejects invalid schema versions, duplicate scenario ids, module traversal, and failing user assertions fail-closed', () => {
    const badSchema = lintSimWorldYaml('schema: 99\nworld: bad\nscenarios: []\n');
    expect(badSchema.ok).toBe(false);
    expect(badSchema.errors.some((e) => e.includes('unsupported version'))).toBe(true);

    const dupIds = lintSimWorldYaml([
      'schema: 1',
      'world: dup-world',
      'scenarios:',
      '  - { id: S1, module: src/ux-sim/sim-world/memory/a.ts }',
      '  - { id: S1, module: src/ux-sim/sim-world/memory/b.ts }',
    ].join('\n'));
    expect(dupIds.ok).toBe(false);
    expect(dupIds.errors.some((e) => e.includes('duplicate scenario id'))).toBe(true);

    const traversal = lintSimWorldYaml([
      'schema: 1',
      'world: bad-mod',
      'scenarios:',
      '  - { id: S1, module: src/ux-sim/sim-world/../../evil.ts }',
    ].join('\n'));
    expect(traversal.ok).toBe(false);
    expect(traversal.errors.some((e) => e.includes('invalid module path'))).toBe(true);

    // Regression detection in user-authored declarative world
    const dir = mkdtempSync(join(tmpdir(), 'sim-user-world-'));
    tempDirs.push(dir);
    const brokenPath = join(dir, 'broken.yaml');
    writeFileSync(brokenPath, [
      'schema: 1',
      'world: broken-user-world',
      'scenarios:',
      '  - id: FAIL-SCENE',
      '    injections:',
      '      - at: +0ms',
      '        logs:',
      '          - category: agent.turn',
      '            event: wrong-event',
      '    expect:',
      '      status: green',
      '      assertions:',
      '        - category: agent.turn',
      '          event: expected-event',
    ].join('\n'));
    const failedRun = runDeclarativeUserWorld(brokenPath, { seeds: [1, 2], engine: 'legacy' });
    expect(failedRun.ok).toBe(false);
    expect(failedRun.failed).toBe(2);
    expect(failedRun.rows[0]!.verdict).toBe('regression');
  });
});
