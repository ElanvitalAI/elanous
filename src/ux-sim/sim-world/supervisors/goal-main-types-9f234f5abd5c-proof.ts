import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { simWorldScenarios as fleet } from '../fleet/union-proves-three-real-jobs.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';

const realScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF',
  title: 'Reported sources typecheck and both real scenarios run',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const files = [
      'src/ux-sim/sim-world/fleet/union-proves-three-real-jobs.sim.test.ts',
      'src/ux-sim/sim-world/graph/WEAVE-FROM-OLD-FORM.ts',
    ].map(file => resolve(repo, file));
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    assert.equal(config.error, undefined, 'tsconfig must be readable');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    assert.deepEqual(parsed.errors, [], 'tsconfig must be valid');
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    for (const file of files) {
      const source = program.getSourceFile(file);
      assert.ok(source, `missing TypeScript source: ${file}`);
      const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
        .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
      assert.deepEqual(errors, [], `${file} must have no TypeScript diagnostics`);
    }
    const fleetScene = fleet[0];
    assert.ok(fleetScene, 'fleet scene must exist');
    const fleetRoot = join(ctx.universeRoot, 'fleet');
    const graphRoot = join(ctx.universeRoot, 'graph');
    mkdirSync(fleetRoot, { recursive: true });
    mkdirSync(graphRoot, { recursive: true });
    assert.deepEqual(await fleetScene.run({ ...ctx, universeRoot: fleetRoot }), { ok: true });
    const old = 'graph_id: sample\nversion: 3\nentry_node: start\nterminal_nodes: [done]\nnodes:\n  - { node_id: start, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: start, on: outcome, map: { ok: done } }\n';
    const input = join(graphRoot, 'old.yaml');
    writeFileSync(input, old);
    const converted = weaveFromOldForm(readFileSync(input, 'utf8'));
    assert.deepEqual(converted.notCarried, []);
    assert.deepEqual(sameEngineInput(old, converted.text), []);
    ctx.recorder.event('main-types.checked', { files: 2, diagnostics: 0, scenarios: 2 });
    return { ok: true };
  },
}];
// GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF — verifies union-proves-three-real-jobs.sim.test.ts and WEAVE-FROM-OLD-FORM.ts
// typecheck with zero diagnostics under strict tsconfig, without forbidden type escapes or weakened product types.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const TARGET_FILES = [
  'src/ux-sim/sim-world/fleet/union-proves-three-real-jobs.sim.test.ts',
  'src/ux-sim/sim-world/graph/WEAVE-FROM-OLD-FORM.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
  /@ts-expect-error/u,
  /\bas\s+never\b/u,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-9F234F5ABD5C-PROOF',
    title: 'Verify union-proves-three-real-jobs.sim.test.ts and WEAVE-FROM-OLD-FORM.ts typecheck cleanly',
    async run(ctx) {
      const startedAt = performance.now();

      // 1 · Verify repository tsconfig.json is valid and compiler strictness is preserved.
      const tsconfigText = ctx.readProduct('tsconfig.json');
      const config = ts.parseConfigFileTextToJson(join(REPO_ROOT, 'tsconfig.json'), tsconfigText);
      if (config.error) {
        return simWorldFailure(
          `tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig-unreadable',
        );
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig invalid: ${parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`,
          'tsconfig-invalid',
        );
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(
          `expected tsconfig strict=true, observed ${String(parsed.options.strict)}`,
          'compiler-settings-weakened',
        );
      }

      // 2 · Verify product types (SimWorldScenarioContext, spawnElanousSync) were not weakened.
      const typesText = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      for (const requiredSig of [
        'readonly recorder: SimWorldRecorder;',
        'readProduct(path: string): string;',
        'device<T>(id: string): T;',
      ]) {
        if (!typesText.includes(requiredSig)) {
          return simWorldFailure(
            `expected SimWorldScenarioContext to keep ${requiredSig}, observed missing or weakened signature`,
            'product-type-weakened',
          );
        }
      }
      const spawnText = ctx.readProduct('src/instance/spawn-elanous.ts');
      if (!spawnText.includes('SpawnSyncReturns<string | Buffer>')) {
        return simWorldFailure(
          'expected spawnElanousSync to keep SpawnSyncReturns<string | Buffer>, observed weakened return type',
          'product-type-weakened',
        );
      }

      // 3 · Run real TypeScript syntactic + semantic diagnostics on both target files.
      const absFiles = TARGET_FILES.map((rel) => resolve(REPO_ROOT, rel));
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });
      const errors: string[] = [];
      for (let i = 0; i < absFiles.length; i++) {
        const file = absFiles[i]!;
        const rel = TARGET_FILES[i]!;
        const source = program.getSourceFile(file);
        if (!source) {
          errors.push(`${rel}: missing from TypeScript program`);
          continue;
        }
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        for (const d of diagnostics) {
          errors.push(`${rel}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }

      const elapsedMs = Math.round(performance.now() - startedAt);
      if (errors.length > 0) {
        ctx.recorder.event('main-types.typecheck-failed', { count: errors.length, first: errors[0] });
        ctx.recorder.event('simkit.metric', { tasks: TARGET_FILES.length, completed: 0, hints: 0, calls: 1, timeMs: elapsedMs });
        return simWorldFailure(errors.join('\n'), 'typecheck-diagnostics-present');
      }

      // 4 · Verify neither target file uses forbidden type escapes.
      for (const rel of TARGET_FILES) {
        let text: string;
        try {
          text = readFileSync(join(REPO_ROOT, rel), 'utf8');
        } catch {
          return simWorldFailure(`${rel}: could not read target file`, 'target-unreadable');
        }
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(
              `${rel}: forbidden type escape ${pattern.source}`,
              'forbidden-type-escape',
            );
          }
        }
      }

      const realScene = realScenarios[0];
      if (!realScene) return simWorldFailure('real scene missing', 'real-scene-missing');
      const realResult = await realScene.run(ctx);
      if (!realResult.ok) return realResult;

      ctx.recorder.event('main-types.typecheck-passed', { files: TARGET_FILES.length, strict: true });
      ctx.recorder.event('simkit.metric', {
        tasks: TARGET_FILES.length,
        completed: TARGET_FILES.length,
        hints: 0,
        calls: 1,
        timeMs: elapsedMs,
      });
      return { ok: true };
    },
  },
];
