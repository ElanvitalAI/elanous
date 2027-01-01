import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { watchHeal } from '../../../kit/director-catch/heal.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-AEB66DED054A-PROOF',
    title: 'Fix TS4104 readonly string[] assignment in director-catch surgery.test.ts',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const file = resolve(repo, 'src/kit/director-catch/surgery.test.ts');
      const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript config must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      assert.deepEqual(parsed.errors, [], 'TypeScript config must be valid');
      const program = ts.createProgram([file], { ...parsed.options, noEmit: true });
      const source = program.getSourceFile(file);
      assert.ok(source, `TypeScript source missing: ${file}`);
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      assert.deepEqual(
        diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`),
        [],
        'src/kit/director-catch/surgery.test.ts must typecheck with zero diagnostics',
      );
      ctx.recorder.event('typecheck', { file: 'src/kit/director-catch/surgery.test.ts', diagnostics: 0 });

      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(join(stateRoot, 'loop-agents/heal'), { recursive: true });
      const t0 = Date.UTC(2026, 11, 23);
      writeJsonAtomic(join(stateRoot, 'loop-agents/heal/last-tick.json'), { at: new Date(t0).toISOString() });
      const calls: (readonly string[])[] = [];
      const findings = new Map([
        ['Fleet canary below target:fleet-canary', { line: 'Fleet canary below target', ref: 'fleet-canary', evidence: 'failed probe' }],
      ]);
      const result = watchHeal(
        stateRoot,
        t0,
        findings,
        () => false,
        args => {
          calls.push(args);
          return { rc: 1, out: 'submit failed' };
        },
        1000,
      );
      assert.equal(calls.length, 1, 'watchHeal must dispatch canary recovery once');
      assert.deepEqual(calls[0], [
        'fail',
        'submit',
        'Fleet canary below target',
        '--kind',
        'loop',
        '--ref',
        'fleet-canary',
        '--by',
        'FED-AUDITOR',
        '--evidence',
        'failed probe',
      ]);
      ctx.recorder.event('watchHeal', { calls: calls.length, result });
      return { ok: true };
    },
  },
];
