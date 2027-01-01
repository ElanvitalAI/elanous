// GOAL-CASE-REPAIR-C41526CE-22810-1-PROOF — Register HOST-WELCOMES-ON-ALL-SCREENS with the one module path that is on main
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runSimWorlds } from '../kernel.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_ID = 'HOST-WELCOMES-ON-ALL-SCREENS';
const EXPECTED_MODULE = 'src/ux-sim/sim-world/supervisors/host-welcomes-on-all-screens.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-C41526CE-22810-1-PROOF',
    title: 'Register HOST-WELCOMES-ON-ALL-SCREENS with the one module path that is on main',
    async run(ctx) {
      try {
        // C1 + W1: Pack loader resolves the registered module path.
        const pack = loadSimWorldPack('supervisors', join(REPO_ROOT, 'src/ux-sim/worlds'));
        const row = pack.scenarios.find((s) => s.id === TARGET_ID);
        assert.ok(row, `Expected ${TARGET_ID} in supervisors pack`);
        assert.equal(row.module, EXPECTED_MODULE, `Expected module ${EXPECTED_MODULE}, got ${row.module}`);

        // W1: Case-sensitive directory entry check (one spelling, no twin).
        const entries = readdirSync(join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors'));
        assert.deepEqual(entries.filter((name) => name.toLowerCase() === 'host-welcomes-on-all-screens.ts'), ['host-welcomes-on-all-screens.ts'], 'Expected one file, in the small letters `eln sim new` writes');

        // W1 + W2: Registered module loads and runs the existing scenario behavior.
        const loaded = await import(pathToFileURL(resolve(REPO_ROOT, row.module)).href) as {
          simWorldScenarios?: readonly SimWorldScenario[];
        };
        assert.deepEqual(loaded.simWorldScenarios?.map((s) => s.id), [TARGET_ID]);
        const hostUniverse = join(ctx.universeRoot, 'host-welcomes');
        mkdirSync(hostUniverse, { recursive: true });
        const hostOutcome = await loaded.simWorldScenarios![0]!.run({
          ...ctx,
          scenarioId: TARGET_ID,
          universeRoot: hostUniverse,
        });
        assert.deepEqual(hostOutcome, { ok: true }, `Expected ${TARGET_ID} to pass`);

        // W2: Recorded supervisor test exists and retains the module path assertion.
        const testPath = join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors/host-welcomes-on-all-screens.sim.test.ts');
        const testSource = readFileSync(testPath, 'utf8');
        assert.equal(testSource.includes(EXPECTED_MODULE), true, 'Expected module path assertion in sim test');

        // W3: Missing/unresolvable module path fails explicitly via runSimWorlds.
        const badPackRoot = join(ctx.universeRoot, 'bad-worlds');
        const badStateRoot = join(ctx.universeRoot, 'bad-state');
        mkdirSync(join(badPackRoot, 'packs/supervisors'), { recursive: true });
        mkdirSync(join(badPackRoot, 'expect/supervisors'), { recursive: true });
        writeFileSync(
          join(badPackRoot, 'packs/supervisors/missing-module.yaml'),
          'schema: 1\nworld: supervisors\nscenarios:\n  - id: MISSING-MODULE\n    module: src/ux-sim/sim-world/supervisors/DOES-NOT-EXIST.ts\n',
        );
        writeFileSync(
          join(badPackRoot, 'expect/supervisors/missing-module.json'),
          JSON.stringify({ schema: 1, entries: { 'supervisors/MISSING-MODULE': { expect: 'green', reason: 'missing module check', greenSince: '2027-01-01' } } }),
        );
        const badSummary = await runSimWorlds({
          packRoot: badPackRoot,
          sourceRoot: REPO_ROOT,
          stateRoot: badStateRoot,
          runId: 'missing-module-proof',
          worldId: 'supervisors',
          only: 'MISSING-MODULE',
          seed: 1,
          engine: 'graph',
          expectBaseFile: null,
        });
        assert.equal(badSummary.ok, false, 'Expected missing module run to fail');
        assert.equal(badSummary.scenarios[0]?.verdict, 'infra-error', 'Expected infra-error verdict for missing module');
        assert.equal((badSummary.scenarios[0]?.diffFirstLine ?? '').includes('module load failed'), true, 'Expected module load failed diagnostic');

        ctx.recorder.event('case-repair-c41526ce-22810-1.verified', {
          module: row.module,
          badVerdict: badSummary.scenarios[0]?.verdict,
        });
        return { ok: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return simWorldFailure(message, message);
      }
    },
  },
];
