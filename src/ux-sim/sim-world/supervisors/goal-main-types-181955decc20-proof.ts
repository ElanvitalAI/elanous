// GOAL-MAIN-TYPES-181955DECC20-PROOF — Verify apps-cost-on-card-rest-e1.ts has no TS2339 render type error
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as appsCostScenarios } from '../nexus/apps-cost-on-card-rest-e1.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-181955DECC20-PROOF',
    title: "Verify apps-cost-on-card-rest-e1.ts has no TS2339 render type error",
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const targetRel = 'src/ux-sim/sim-world/nexus/apps-cost-on-card-rest-e1.ts';
      const targetFile = resolve(repo, targetRel);
      const sourceText = readFileSync(targetFile, 'utf8');

      assert.doesNotMatch(sourceText, /\bany\b/, `${targetRel} must not use any`);
      assert.doesNotMatch(sourceText, /\bas\s+unknown\s+as\b/, `${targetRel} must not use as unknown as`);
      assert.doesNotMatch(sourceText, /@ts-ignore/, `${targetRel} must not use @ts-ignore`);

      const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript config must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      assert.deepEqual(parsed.errors, [], 'TypeScript config must be valid');

      const program = ts.createProgram([targetFile], { ...parsed.options, noEmit: true });
      const source = program.getSourceFile(targetFile);
      assert.ok(source, `TypeScript source missing: ${targetFile}`);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      assert.deepEqual(
        diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`),
        [],
        `${targetRel} must typecheck cleanly`,
      );

      const scenario = appsCostScenarios[0];
      assert.ok(scenario, 'APPS-COST-ON-CARD-REST-E1 scenario must exist');
      const appsRoot = join(ctx.universeRoot, 'apps-cost');
      mkdirSync(appsRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot: appsRoot });
      assert.deepEqual(result, { ok: true }, 'APPS-COST-ON-CARD-REST-E1 must pass');

      ctx.recorder.event('verified', { scene: ctx.scenarioId, target: targetRel });
      return { ok: true };
    },
  },
];
