// Check the reported test with TypeScript, then exercise the real ledger reader on a synthetic file.
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { readResourceLedgerKinds, resetLedgerKindCache } from '../../../resource-ledger/kind-reader.js';
import type { KeepLast } from '../../../resource-ledger/kind-reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-7ACD4C3D49B2-PROOF',
  title: 'Ledger kind reader callback type safety',
  async run(ctx) {
    const file = resolve('src/resource-ledger/kind-reader.test.ts');
    const program = ts.createProgram([file], { noEmit: true, strict: true, skipLibCheck: true,
      moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022, types: ['bun-types'], allowImportingTsExtensions: true });
    const source = program.getSourceFile(file);
    assert.ok(source, 'test source must be readable');
    const errors = program.getSemanticDiagnostics(source).filter(d => d.category === ts.DiagnosticCategory.Error)
      .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    ctx.recorder.event('kind-reader.typecheck', { errors });
    assert.deepEqual(errors, [], 'kind-reader test semantic errors');
    const path = join(ctx.universeRoot, 'events.jsonl');
    writeFileSync(path, '{"event":"llm-override","at":"2026-12-23T00:00:00.000Z","by":"OP","op":"clear","id":"a","why":"first"}\n');
    const keep: KeepLast = { name: 'scene-last', key: row => row.event === 'llm-override' ? row.id : null };
    try {
      assert.deepEqual(readResourceLedgerKinds(['llm-override'], path, keep).map(row => row.why), ['first']);
      appendFileSync(path, '{"event":"llm-override","at":"2026-12-23T00:00:00.000Z","by":"OP","op":"clear","id":"a","why":"second"}\n');
      assert.deepEqual(readResourceLedgerKinds(['llm-override'], path, keep).map(row => row.why), ['second']);
      assert.throws(() => readResourceLedgerKinds(['llm-override'], `${path}.missing`, keep));
    } finally { resetLedgerKindCache(); }
    return { ok: true };
  },
}];
