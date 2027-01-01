// ELAN-ASK-RUN-AF4205E5-1E3B-4246-AF78-FB06C508A845-1 — TYPE-CHECK-SCENE-CLASSIFICATION
// Proves that the SimKit type-check-scene classifier identifies declared type-program scenes
// and scene sources calling createProgram, tsc, or tsgo without classifying ordinary scenes as type checks.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyTypeCheckScene, isTypeCheckScene } from '../../simkit/type-check-scene.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TYPE-CHECK-SCENE-CLASSIFICATION',
    title: 'Type-program scenes are identified',
    async run(ctx) {
      const scenesDir = join(ctx.universeRoot, 'scenes');
      mkdirSync(scenesDir, { recursive: true });

      const declaredPath = join(scenesDir, 'declared.ts');
      writeFileSync(declaredPath, 'export async function run() { return { ok: true }; }\n');

      const createProgramPath = join(scenesDir, 'create-program.ts');
      writeFileSync(
        createProgramPath,
        [
          "import ts from 'typescript';",
          'export function check(file: string) {',
          '  return ts.createProgram([file], { noEmit: true }).getSemanticDiagnostics();',
          '}',
          '',
        ].join('\n'),
      );

      const tscPath = join(scenesDir, 'run-tsc.ts');
      writeFileSync(
        tscPath,
        [
          "import { spawnSync } from 'node:child_process';",
          'export function check() {',
          "  return spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { encoding: 'utf8' });",
          '}',
          '',
        ].join('\n'),
      );

      const tsgoPath = join(scenesDir, 'run-tsgo.ts');
      writeFileSync(
        tsgoPath,
        [
          "import { spawnSync } from 'node:child_process';",
          "import { join } from 'node:path';",
          'export function check(repo: string) {',
          "  return spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--noEmit'], { encoding: 'utf8' });",
          '}',
          '',
        ].join('\n'),
      );

      const ordinaryPath = join(scenesDir, 'ordinary.ts');
      writeFileSync(
        ordinaryPath,
        [
          "import { createSourceFile, ScriptTarget } from 'typescript';",
          '// Comment mentioning ts.createProgram, tsc, and tsgo.',
          'export function run(recorder: { event: (k: string, d?: unknown) => void }) {',
          "  const sf = createSourceFile('a.ts', 'export const x = 1;', ScriptTarget.Latest, true);",
          "  recorder.event('tsgo', { cmd: 'tsc', fn: 'createProgram' });",
          '  return { statements: sf.statements.length };',
          '}',
          '',
        ].join('\n'),
      );

      const declared = classifyTypeCheckScene({
        row: { id: 'DECLARED', module: 'scenes/declared.ts', needs: ['type-program'] },
        repoRoot: ctx.universeRoot,
      });
      const viaCreateProgram = classifyTypeCheckScene({ modulePath: createProgramPath });
      const viaTsc = classifyTypeCheckScene({ modulePath: tscPath });
      const viaTsgo = classifyTypeCheckScene({ modulePath: tsgoPath });
      const ordinary = classifyTypeCheckScene({
        row: { id: 'ORDINARY', module: 'scenes/ordinary.ts' },
        repoRoot: ctx.universeRoot,
      });

      let unreadableError = '';
      try {
        isTypeCheckScene({ modulePath: join(scenesDir, 'missing.ts') });
      } catch (error) {
        unreadableError = error instanceof Error ? error.message : String(error);
      }

      ctx.recorder.event('type-check-scene.classified', {
        declared,
        viaCreateProgram,
        viaTsc,
        viaTsgo,
        ordinary,
        unreadableError,
      });

      assert.deepEqual(declared, { isTypeCheck: true, reason: 'declared', signals: ['declared'] });
      assert.deepEqual(viaCreateProgram, { isTypeCheck: true, reason: 'createProgram', signals: ['createProgram'] });
      assert.deepEqual(viaTsc, { isTypeCheck: true, reason: 'tsc', signals: ['tsc'] });
      assert.deepEqual(viaTsgo, { isTypeCheck: true, reason: 'tsgo', signals: ['tsgo'] });
      assert.deepEqual(ordinary, { isTypeCheck: false, reason: null, signals: [] });
      assert.ok(unreadableError.startsWith('could not read scene source '), `unexpected error: ${unreadableError}`);

      return { ok: true, reason: 'Declared and createProgram/tsc/tsgo scenes classified; ordinary scene excluded.' };
    },
  },
];
