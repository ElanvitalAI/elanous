// GOAL-MAIN-TYPES-442E2AAA41B3-PROOF — apps-cost-on-card-rest-e1 typechecks and runs
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as appsCostScenarios } from '../nexus/apps-cost-on-card-rest-e1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-442E2AAA41B3-PROOF',
    title: 'apps-cost-on-card-rest-e1 typechecks and runs',
    async run(ctx) {
      try {
        const repo = resolve(import.meta.dir, '../../../..');
        const targetRel = 'src/ux-sim/sim-world/nexus/apps-cost-on-card-rest-e1.ts';
        const targetFile = resolve(repo, targetRel);

        const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
        assert.equal(config.error, undefined, 'TypeScript config must be readable');
        const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
        assert.deepEqual(parsed.errors, [], 'TypeScript config must be valid');

        const program = ts.createProgram([targetFile], { ...parsed.options, noEmit: true });
        const source = program.getSourceFile(targetFile);
        assert.ok(source, `TypeScript source missing: ${targetFile}`);
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        const formatted = diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        ctx.recorder.event('typecheck.checked', { file: targetRel, errors: formatted.length });
        assert.deepEqual(formatted, [], `${targetRel} must typecheck`);

        const text = readFileSync(targetFile, 'utf8');
        assert.equal(/\bas\s+unknown\s+as\b/.test(text), false, 'must not use `as unknown as`');
        assert.equal(/@ts-ignore/.test(text), false, 'must not use `@ts-ignore`');
        assert.equal(/\b(?:as|:)\s*any\b/.test(text), false, 'must not use `any`');

        const appsScene = appsCostScenarios[0];
        assert.ok(appsScene, 'apps-cost-on-card-rest-e1 scene must exist');
        const appsRoot = join(ctx.universeRoot, 'apps-cost');
        mkdirSync(appsRoot, { recursive: true });
        const res = await appsScene.run({ ...ctx, universeRoot: appsRoot });
        assert.deepEqual(res, { ok: true }, 'apps-cost-on-card-rest-e1 must pass');

        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error));
      }
    },
  },
];
