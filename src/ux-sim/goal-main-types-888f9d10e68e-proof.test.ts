import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from './sim-world/kernel.js';
import { releaseLoopProcessEnvDiagnostics, simWorldScenarios } from './sim-world/supervisors/goal-main-types-888f9d10e68e-proof.js';

const id = 'GOAL-MAIN-TYPES-888F9D10E68E-PROOF';

test('missing test files are diagnostics, never a clean typecheck', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-missing-'));
  try {
    expect(releaseLoopProcessEnvDiagnostics(root)).toEqual([
      'scripts/release-loop/traffic-prep-node.test.ts: source file missing',
      'scripts/release-loop/unattended-release.test.ts: source file missing',
      'scripts/release-loop/hand-response-node.test.ts: source file missing',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('invalid NODE_ENV values are reported as semantic errors', () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-invalid-env-'));
  try {
    const dir = join(root, 'scripts/release-loop');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'traffic-prep-node.test.ts'), "const env: NodeJS.ProcessEnv = { NODE_ENV: 42 };\n");
    writeFileSync(join(dir, 'unattended-release.test.ts'), "const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };\n");
    writeFileSync(join(dir, 'hand-response-node.test.ts'), "const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };\n");
    const errors = releaseLoopProcessEnvDiagnostics(root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('scripts/release-loop/traffic-prep-node.test.ts:1:34: TS2322:');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('scenario records both semantic and focused test checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-events-'));
  const events: Array<{ name: string; data: unknown }> = [];
  try {
    const scene = simWorldScenarios[0]!;
    const ctx = { universeRoot: root, recorder: { event(name: string, data: unknown) { events.push({ name, data }); } } } as Parameters<typeof scene.run>[0];
    const outcome: unknown = await scene.run(ctx);   // the summary is more than a scene outcome declares
    expect(outcome).toEqual({ ok: true, summary: '3/3 focused release-loop tests pass with NODE_ENV supplied' });
    expect(events).toEqual([
      { name: 'main-types.release-loop-process-env', data: { files: ['scripts/release-loop/traffic-prep-node.test.ts', 'scripts/release-loop/unattended-release.test.ts', 'scripts/release-loop/hand-response-node.test.ts'], errorCount: 0, errors: [] } },
      { name: 'focused-tests-green', data: { files: ['scripts/release-loop/traffic-prep-node.test.ts', 'scripts/release-loop/unattended-release.test.ts', 'scripts/release-loop/hand-response-node.test.ts'], nodeEnv: 'test' } },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('registered proof runs the semantic check and real focused tests in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-proof-'));
  try {
    const pack = Bun.YAML.parse(readFileSync('src/ux-sim/worlds/packs/supervisors/goal-main-types-888f9d10e68e-proof.yaml', 'utf8'));
    expect(pack).toEqual({ schema: 1, world: 'supervisors', scenarios: [{ id, module: 'src/ux-sim/sim-world/supervisors/goal-main-types-888f9d10e68e-proof.ts' }] });
    const table = JSON.parse(readFileSync('src/ux-sim/worlds/expect/supervisors/goal-main-types-888f9d10e68e-proof.json', 'utf8'));
    expect(table.entries[`supervisors/${id}`].expect).toBe('green');
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'main-types-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
