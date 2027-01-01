import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { loadChaosCatalog } from '../../../kit/chaos-drill/catalog.js';
import { runDrill } from '../../../kit/chaos-drill/executor.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const source = join(repo, 'src/kit/chaos-drill/lying-diagnosis.ts');
const mirror = join(repo, 'types/next-process-env-mirror.d.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-8FC385603C3758946D57E485-PROOF',
  title: 'Verify the lying diagnosis environment type',
  async run(ctx) {
    // Compile the real file with the same required NODE_ENV augmentation as the gate.
    const program = ts.createProgram([source, mirror], {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true,
      skipLibCheck: true, noEmit: true, types: ['bun-types'],
    });
    const file = program.getSourceFile(source);
    assert.ok(file, 'TypeScript must load lying-diagnosis.ts');
    const errors = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]
      .filter(d => d.category === ts.DiagnosticCategory.Error);
    assert.deepEqual(errors.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);

    // Exercise the real drill with isolated state and retain an unrelated PR record.
    const root = join(ctx.universeRoot, 'drill');
    const pr = join(root, 'unrelated-pr.txt');
    mkdirSync(root, { recursive: true });
    writeFileSync(pr, 'PR 12345: keep this change\n');
    const result = await runDrill(loadChaosCatalog(), 'lying.stale-cause-incomplete-tick', {
      universe: 'test', root, now: new Date('2026-12-26T00:00:00.000Z'),
    });
    assert.equal(result.verdict, 'PASS');
    assert.equal(result.detectTruthful, true);
    assert.equal(result.detectedBy, 'BOTTLENECK-DOCTOR');
    assert.equal(readFileSync(pr, 'utf8'), 'PR 12345: keep this change\n');
    ctx.recorder.event('lying-diagnosis.typecheck', { diagnostics: 0, verdict: 'PASS' });
    return { ok: true };
  },
}];
