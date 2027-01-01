import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import ts from 'typescript';
import { runRailEventDrivenInstallProof } from './rail-event-driven-harness.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const target = resolve(root, 'src/ux-sim/sim-world/supervisors/rail-landing-scene-fixture.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-6D5448A3EED664E8D388A0C6-PROOF',
  title: 'Rail landing environment satisfies step dependencies',
  async run(ctx) {
    const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    assert.deepEqual(parsed.errors, [], 'TypeScript configuration must parse');
    const program = ts.createProgram([target, resolve(root, 'types/next-process-env-mirror.d.ts')], {
      ...parsed.options, noEmit: true, incremental: false, composite: false,
    });
    const source = program.getSourceFile(target);
    assert.ok(source, 'rail landing fixture must be readable');
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
      .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('rail-fixture-typecheck', { diagnostics });
    assert.deepEqual(diagnostics, [], 'rail landing fixture must typecheck');
    const proof = await runRailEventDrivenInstallProof(ctx.universeRoot);
    assert.equal(proof.green.atMinute, 25);
    assert.deepEqual(proof.red, { verdict: 'red', calls: 0, railEvents: 0 });
    return { ok: true };
  },
}];
