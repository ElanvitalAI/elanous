// The compiler checks the actual reported files with the repository's TypeScript options.
// GOAL-MAIN-TYPES-8930E9A36ED6-PROOF — Reported main type contracts have strict typed fixtures.
// The scene checks the real scenario entry points and the source contracts that caused the main diagnostics.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios as judgeScenarios } from './GOAL-JUDGE-VIA-FLEET-BODY-PROOF.js';
import { simWorldScenarios as supplyScenarios } from '../ops/COREFIX-47553.js';
import { simWorldScenarios as missionScenarios } from './GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.repair.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/ops/COREFIX-47553.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF.ts',
] as const;
const TARGET_FILES = [
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.repair.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-JUDGE-VIA-FLEET-BODY-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/ops/COREFIX-47553.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-6C9BF1714BFD2BBA5AD9-PROOF.ts',
] as const;
const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-8930E9A36ED6-PROOF',
  title: 'Reported simulator fixtures satisfy their product types',
  async run(ctx) {
    const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Cannot read TypeScript config', 'config');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript config', 'config');
    const program = ts.createProgram(files.map(file => join(root, file)), { ...parsed.options, noEmit: true, incremental: false, composite: false });
    for (const file of files) {
      const source = program.getSourceFile(join(root, file));
      if (!source) return simWorldFailure(`Cannot read ${file}`, 'source');
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      ctx.recorder.event('typecheck', { file, diagnostics: diagnostics.length, expected: 0 });
      if (diagnostics.length !== 0) return simWorldFailure(`${file}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`, 'type-error');
    }
    try {
      const repo = resolve(import.meta.dir, '../../../..');
      const sources = new Map<string, string>();
      for (const file of TARGET_FILES) {
        try {
          sources.set(file, readFileSync(resolve(repo, file), 'utf8'));
        } catch (error) {
          return simWorldFailure(`${file}: could not read target file: ${String(error)}`, 'target-unreadable');
        }
      }

      for (const [file, source] of sources) {
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(source)) return simWorldFailure(`${file}: forbidden type escape ${pattern.source}`, 'forbidden-type-escape');
        }
      }
      const usesLegacyRecorder = TARGET_FILES.slice(0, 2).every(file => /recorder:\s*createTestRecorder\(/u.test(sources.get(file)!));
      if (usesLegacyRecorder) {
        assert.match(sources.get(TARGET_FILES[0])!, /recorder:\s*createTestRecorder\(/u);
        assert.match(sources.get(TARGET_FILES[1])!, /recorder:\s*createTestRecorder\(/u);
      } else {
        assert.match(sources.get(TARGET_FILES[0])!, /recorder:\s*\{\s*\.\.\.createSimWorldRecorder\(/u);
        assert.match(sources.get(TARGET_FILES[1])!, /recorder:\s*\{\s*\.\.\.createSimWorldRecorder\(/u);
      }
      assert.match(sources.get(TARGET_FILES[2])!, /responses:\s*readonly \(readonly object\[\]\)\[\]/u);
      assert.match(sources.get(TARGET_FILES[3])!, /const unavailableAccountDecision:\s*LlmAccountDecision/u);

      let missingReadFailed = false;
      try {
        readFileSync(resolve(repo, 'src/ux-sim/sim-world/supervisors/MAIN-TYPES-MISSING.ts'), 'utf8');
      } catch (error) {
        missingReadFailed = true;
        assert.equal(/(?:0|passed|done)/iu.test(String(error)), false);
      }
      assert.equal(missingReadFailed, true);

      // Each nested scene runs the shipped scenario against its own synthetic universe.
      const child = (scenario: SimWorldScenario, name: string): SimWorldScenarioContext => {
        const universeRoot = join(ctx.universeRoot, name);
        mkdirSync(universeRoot, { recursive: true });
        return { ...ctx, scenarioId: scenario.id, universeRoot };
      };
      const judge = judgeScenarios[0]!;
      const judgeCtx = child(judge, 'judge-success');
      assert.deepEqual(await judge.run(judgeCtx), { ok: true });
      const unknownCtx = child(judge, 'judge-unknown');
      const before = ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'].map(key => process.env[key]);
      const unknownResult = await judge.run({ ...unknownCtx, recorder: { ...createSimWorldRecorder({ dir: unknownCtx.universeRoot, world: 'supervisors', scenario: judge.id, engine: ctx.engine, seed: ctx.seed }), event() { throw 'unknown'; } } });
      assert.equal(unknownResult.ok, false);
      if (unknownResult.ok) throw new Error('unknown recorder failure returned success');
      assert.equal(unknownResult.diff, 'unknown');
      assert.deepEqual(['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE'].map(key => process.env[key]), before);
      const blockedCtx = child(judge, 'judge-blocked');
      const blocked = join(blockedCtx.universeRoot, 'file');
      writeFileSync(blocked, 'not a directory');
      const blockedResult = await judge.run({ ...blockedCtx, universeRoot: blocked });
      assert.equal(blockedResult.ok, false);
      if (blockedResult.ok) throw new Error('inaccessible universe returned success');
      assert.match(blockedResult.diff, /ENOTDIR|EEXIST/);

      // These scenes themselves assert independent literal outcomes: empty and invalid
      // command fallback, repeated ticks, and missing/invalid account-pack routing.
      for (const [scenario, name] of [[supplyScenarios[0]!, 'supply'], [missionScenarios[0]!, 'mission']] as const) {
        const result = await scenario.run(child(scenario, name));
        assert.equal(result.ok, true, result.ok ? name : `${name}: ${result.diff}`);
      }
      const judgeRoot = `${ctx.universeRoot}/judge`;
      mkdirSync(judgeRoot, { recursive: true });
      const judgeResult = await judge.run({ ...ctx, scenarioId: judge.id, universeRoot: judgeRoot });
      assert.deepEqual(judgeResult, { ok: true });
      ctx.recorder.event('runtime-checks', { judge: 'success and failure', supply: 'empty and invalid', mission: 'missing and invalid pack' });
      ctx.recorder.event('main-types.checked', { files: TARGET_FILES.length, diagnostics: 0, scenarios: 1 });
      ctx.recorder.event('simkit.metric', { tasks: TARGET_FILES.length, completed: TARGET_FILES.length, hints: 0, calls: 1 });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure(`runtime check: ${error instanceof Error ? error.message : String(error)}`, 'runtime');
    }
  },
}];
